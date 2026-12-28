import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { POST as report } from "@/app/api/reports/route";
import * as model from "@/ai/model";
import { db } from "@/db/client";
import { appliances, photoReadings, photos } from "@/db/schema";
import { StorageUnavailableError } from "@/domain/errors";
import { submitReport } from "@/db/tickets";
import { GET as ticketPhotos } from "@/app/api/tickets/[ticketId]/photos/route";
import { removeUnusedPhotos } from "@/db/photos";
import { photoStore } from "@/storage/store";
import { awsError, fakeBedrock, jsonAnswer } from "../unit/fake-bedrock";
import {
  announcement, announcePhoto, completePhoto, open, photo, put, readStored, sendPhoto, startConversation, storePhoto, takeTurn,
} from "./conversations";
import { newUnit, reportFor } from "./homes";
import { MANAGER, signInAs } from "./users";

const EMPTY = { readable: true, summary: null, danger: null, brand: null, model: null, serial: null, errorCode: null };
const DISHWASHER = { name: "Dishwasher", brand: "Brightwell", model: "BW-D300", serial: "BW24-01783" };

function setAnswer(answer: () => Response | Promise<Response>) {
  const fake = fakeBedrock(answer);
  vi.spyOn(model, "getChatModel").mockResolvedValue(fake.chat);
  return fake.sent;
}
const readingsOf = (id: string) => db().select().from(photoReadings).where(eq(photoReadings.conversationId, id));
const codeOf = async (res: Response) => [res.status, (await res.json()).type.split(":").at(-1)];
const leak = photo("sink-leak.jpg");

afterAll(() => db().$client.end());
afterEach(() => {
  vi.restoreAllMocks();
});

// Fails when a drawing changes and the mock no longer knows it.
test.each([
  ["sink-leak.jpg", "image/jpeg", "[mock] Water drips from the pipe under a sink."],
  ["label-worn.png", "image/png", "Dishwasher: Brightwell BW-D300."],
  ["display.jpg", "image/jpeg", "The label says Brightwell. The display shows E4."],
  ["blurry.webp", "image/webp", null],
] as const)("the mock reads %s", async (name, type, draftText) => {
  const unitId = await newUnit();
  await db().insert(appliances).values({ ...DISHWASHER, unitId });
  const res = await sendPhoto(await startConversation(unitId), photo(name), type);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ draftText, emergency: null, reused: false });
});

test("the draft text becomes the next message, and the report is about the leak", async () => {
  const id = await startConversation();
  const { draftText } = await (await sendPhoto(id, leak, "image/jpeg")).json();
  const { turn } = await (await takeTurn(id, draftText)).json();
  expect(turn).toMatchObject({ kind: "draft", report: { category: "plumbing", description: draftText } });
});

test("a photo of a danger answers at once and prepares an emergency report", async () => {
  const unitId = await newUnit();
  const id = await startConversation(unitId);
  const { draftText, emergency } = await (await sendPhoto(id, photo("outlet-burnt.jpg"), "image/jpeg")).json();
  expect(emergency.safetyInstructions).toHaveLength(1);
  const { category, safety } = emergency;
  const body = { unitId, clientRequestId: randomUUID(), conversationId: id, category, safety, description: draftText };
  const res = await report(
    new Request("http://test.local/api/reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    {},
  );
  expect((await res.json()).ticket).toMatchObject({ severity: "emergency", triggers: ["fire_or_electrical"] });
});

test("an appliance of another home is not recognized", async () => {
  await db().insert(appliances).values({ ...DISHWASHER, unitId: await newUnit() });
  const res = await sendPhoto(await startConversation(), photo("label-worn.png"), "image/png");
  expect(await res.json()).toMatchObject({ appliance: null, applianceMatch: "unknown" });
});

test("the same photo is paid for once and checked again each time", async () => {
  const unitId = await newUnit();
  const id = await startConversation(unitId);
  const sent = setAnswer(() => jsonAnswer({ ...EMPTY, serial: DISHWASHER.serial }));
  const first = await (await sendPhoto(id, leak, "image/jpeg")).json();
  expect(first).toMatchObject({ applianceMatch: "unknown", reused: false, usage: { inputTokens: 700 } });
  expect(first.image).toEqual({ type: "image/jpeg", width: 900, height: 675, seenAs: { width: 900, height: 675, tokens: 825 } });

  await db().insert(appliances).values({ ...DISHWASHER, unitId });
  const again = await (await sendPhoto(id, leak, "image/jpeg")).json();
  expect(again).toMatchObject({ applianceMatch: "serial", reused: true, usage: null });
  expect(sent).toHaveLength(1);

  // Another conversation shares nothing.
  await sendPhoto(await startConversation(unitId), leak, "image/jpeg");
  expect(sent).toHaveLength(2);
});

test("ten photos per conversation; a known one still works after that", async () => {
  const id = await startConversation();
  await sendPhoto(id, leak, "image/jpeg");
  const [{ content, promptVersion, modelId }] = await readingsOf(id);
  const others = Array.from({ length: 9 }, (_, i) => ({
    conversationId: id, imageHash: `h${i}`, promptVersion, modelId, content,
  }));
  await db().insert(photoReadings).values(others);
  expect(await codeOf(await sendPhoto(id, photo("display.jpg"), "image/jpeg"))).toEqual([409, "photo_limit"]);
  expect((await sendPhoto(id, leak, "image/jpeg")).status).toBe(200);
});

test.each([
  [400, "ValidationException", 422, "image_unreadable", "bad_request"],
  [429, "ThrottlingException", 503, "photo_not_read", "throttled"],
])("Bedrock answers %i %s", async (awsStatus, name, status, code, reason) => {
  setAnswer(() => awsError(awsStatus, name));
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const id = await startConversation();
  expect(await codeOf(await sendPhoto(id, leak, "image/jpeg"))).toEqual([status, code]);
  expect(log.mock.calls).toEqual([
    ["[demo-1] photo not read:", { reason, name: "APICallError", status: awsStatus, apiError: name }],
  ]);
  // Nothing was stored, so the same photo can be tried again.
  expect(await readingsOf(id)).toEqual([]);
});

test("a tenant who leaves stops the model call", async () => {
  const client = new AbortController();
  setAnswer(() => {
    queueMicrotask(() => client.abort());
    return new Promise<Response>(() => {});
  });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect((await sendPhoto(await startConversation(), leak, "image/jpeg", client.signal)).status).toBe(499);
  expect(info).toHaveBeenCalledTimes(1);
  expect(warn).not.toHaveBeenCalled();
});

const rowOf = async (id: string) => (await db().select().from(photos).where(eq(photos.id, id)))[0];
const fileOf = async (id: string) => photoStore().read((await rowOf(id)).storageKey, Infinity);
const announced = async (id: string, change = {}) =>
  (await announcePhoto(id, { ...announcement(leak, "image/jpeg"), ...change })).json();

describe("an upload", () => {
  test("goes from the announcement to a stored and checked file", async () => {
    const id = await startConversation();
    const res = await announcePhoto(id, announcement(leak, "image/jpeg"));
    expect(res.status).toBe(201);
    const { id: photoId, upload } = await res.json();
    expect(upload.url).not.toContain(id); // the address says nothing
    expect(await codeOf(await completePhoto(id, photoId))).toEqual([409, "upload_missing"]);
    expect(await codeOf(await readStored(id, photoId))).toEqual([409, "upload_missing"]);

    expect((await put(upload, leak)).status).toBe(200);
    for (let i = 0; i < 2; i++) {
      expect(await (await completePhoto(id, photoId)).json()).toEqual({ id: photoId, status: "stored" });
    }
    expect(Buffer.from((await fileOf(photoId))!).equals(leak)).toBe(true);
    expect((await rowOf(photoId)).sha256).toMatch(/^[0-9a-f]{64}$/);
    // The link was used. Otherwise the photo could be replaced after the check.
    expect(await codeOf(await put(upload, leak))).toEqual([412, "already_uploaded"]);
  });

  test("the link allows nothing but the announced file", async () => {
    const id = await startConversation();
    const { upload } = await announced(id);
    const refused = async (change: { url?: string; headers?: Record<string, string> }, body = leak) =>
      codeOf(await put({ ...upload, ...change }, body));
    expect(await refused({ headers: { "content-type": "image/png" } })).toEqual([403, "link_refused"]);
    expect(await refused({}, leak.slice(0, -1))).toEqual([403, "link_refused"]);
    expect(await refused({ url: upload.url.replace(/bytes=\d+/, "bytes=9") })).toEqual([403, "link_refused"]);
    expect(await refused({ url: upload.url.replace("photos/", "other/") })).toEqual([403, "link_refused"]);
    expect(await codeOf(await open(upload.url))).toEqual([403, "link_refused"]); // not for reading
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
    expect(await refused({})).toEqual([403, "link_refused"]);
  });

  const text = new TextEncoder().encode("not a picture");
  test.each([
    ["another type", { type: "image/png" }, leak, "image_type_mismatch"],
    ["another size in pixels", { width: 10 }, leak, "upload_mismatch"],
    ["no picture at all", { bytes: text.length }, text, "image_type_mismatch"],
    ["the place where it was taken", announcement(photo("phone.jpg"), "image/jpeg"), photo("phone.jpg"), "image_has_extra_data"],
  ])("with %s is refused and deleted", async (_name, change, bytes, code) => {
    const id = await startConversation();
    const { id: photoId, upload } = await announced(id, change);
    expect((await put(upload, bytes)).status).toBe(200);
    expect((await codeOf(await completePhoto(id, photoId)))[1]).toBe(code);
    expect(await fileOf(photoId)).toBeNull();
    expect((await rowOf(photoId)).status).toBe("pending");
  });

  test("needs an open conversation and its own photo, and has limits", async () => {
    expect((await announcePhoto(randomUUID(), announcement(leak, "image/jpeg"))).status).toBe(404);
    const unitId = await newUnit();
    const id = await startConversation(unitId);
    for (const change of [{ type: "image/heic" }, { bytes: 3_750_001 }, { width: 8001 }, { height: 0 }]) {
      expect((await announcePhoto(id, { ...announcement(leak, "image/jpeg"), ...change })).status).toBe(422);
    }
    const { id: photoId } = await announced(id);
    expect((await completePhoto(await startConversation(), photoId)).status).toBe(404);
    for (let i = 1; i < 20; i++) await announced(id);
    expect(await codeOf(await announcePhoto(id, announcement(leak, "image/jpeg")))).toEqual([409, "photo_limit"]);
    await submitReport(reportFor(unitId, { conversationId: id }));
    expect(await codeOf(await completePhoto(id, photoId))).toEqual([409, "conversation_closed"]);
    expect(await codeOf(await announcePhoto(id, announcement(leak, "image/jpeg")))).toEqual([409, "conversation_closed"]);
  });

  test("a storage that does not answer is no bug of ours, and the photo can be completed later", async () => {
    const id = await startConversation();
    const { id: photoId, upload } = await announced(id);
    await put(upload, leak);
    vi.spyOn(photoStore(), "read").mockRejectedValueOnce(new StorageUnavailableError("status 503"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await codeOf(await completePhoto(id, photoId))).toEqual([503, "storage_unavailable"]);
    expect(warn.mock.calls[0][1]).toBe("photo storage: status 503");
    expect((await completePhoto(id, photoId)).status).toBe(200);
  });

  test("a file that changed after the check is not sent to the model", async () => {
    const id = await startConversation();
    const photoId = await storePhoto(id, leak);
    const sent = setAnswer(() => jsonAnswer(EMPTY));
    vi.spyOn(photoStore(), "read").mockResolvedValue(photo("display.jpg"));
    expect(await codeOf(await readStored(id, photoId))).toEqual([409, "upload_missing"]);
    expect(sent).toHaveLength(0);
  });
});

describe("photos of a report", () => {
  const listed = async (ticketId: string) => {
    signInAs(MANAGER);
    return ticketPhotos(new Request("http://test.local"), { params: Promise.resolve({ ticketId }) });
  };

  test("the ticket has the photos that the tenant sent, and no others", async () => {
    const unitId = await newUnit();
    const id = await startConversation(unitId);
    const sent = await storePhoto(id, leak);
    const removed = await storePhoto(id, photo("display.jpg"));
    const { id: unfinished } = await announced(id);
    const foreign = await storePhoto(await startConversation(), leak);
    // A missing photo does not stop the report.
    const photoIds = [sent, unfinished, foreign, randomUUID()];
    const report = reportFor(unitId, { conversationId: id, photoIds });
    const { ticketId, reportId } = await submitReport(report);
    expect((await submitReport(report)).created).toBe(false);
    await expect(submitReport({ ...report, photoIds: [removed] })).rejects.toThrow("different content");

    const { photos: list } = await (await listed(ticketId)).json();
    expect(list).toEqual([{ id: sent, reportId, width: 900, height: 675, url: expect.any(String) }]);
    const file = await open(list[0].url);
    expect(file.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await file.arrayBuffer()).equals(leak)).toBe(true);
  });

  test("staff only", async () => {
    const { ticketId } = await submitReport(reportFor(await newUnit()));
    const res = await ticketPhotos(new Request("http://test.local"), { params: Promise.resolve({ ticketId }) });
    expect(await codeOf(res)).toEqual([403, "forbidden"]); // the tenant of this home
    expect((await listed(ticketId)).status).toBe(200);
  });

  test("old photos that no report used are deleted with their files", async () => {
    const unitId = await newUnit();
    const id = await startConversation(unitId);
    const [used, unused, recent] = [await storePhoto(id, leak), await storePhoto(id, leak), await storePhoto(id, leak)];
    await submitReport(reportFor(unitId, { conversationId: id, photoIds: [used] }));
    const old = sql`now() - interval '2 days'`;
    for (const photoId of [used, unused]) await db().update(photos).set({ createdAt: old }).where(eq(photos.id, photoId));
    const { storageKey } = await rowOf(unused);
    const store = photoStore();
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // If the file cannot be deleted, the row stays, so the next run tries again.
    vi.spyOn(store, "remove").mockRejectedValueOnce(new Error("down"));
    await expect(removeUnusedPhotos(store, yesterday)).rejects.toThrow("down");
    expect(await rowOf(unused)).toBeDefined();

    expect(await removeUnusedPhotos(store, yesterday)).toBe(1);
    expect(await store.read(storageKey, Infinity)).toBeNull();
    expect(await rowOf(unused)).toBeUndefined();
    expect(await fileOf(used)).not.toBeNull();
    expect(await fileOf(recent)).not.toBeNull();
  });
});
