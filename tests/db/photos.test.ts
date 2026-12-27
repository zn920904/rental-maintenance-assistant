import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { POST as report } from "@/app/api/reports/route";
import * as model from "@/ai/model";
import { db } from "@/db/client";
import { appliances, photoReadings } from "@/db/schema";
import { submitReport } from "@/db/tickets";
import { awsError, fakeBedrock, jsonAnswer } from "../unit/fake-bedrock";
import { photo, sendPhoto, startConversation, takeTurn } from "./conversations";
import { newUnit, reportFor } from "./homes";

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
])("the mock reads %s", async (name, type, draftText) => {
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

test("the photo itself is not stored", async () => {
  const id = await startConversation();
  await sendPhoto(id, leak, "image/jpeg");
  const [row] = await readingsOf(id);
  expect(Object.keys(row).sort()).toEqual(["content", "conversationId", "createdAt", "imageHash", "modelId", "promptVersion"]);
  expect(JSON.stringify(row).length).toBeLessThan(1000);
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

test("unknown and closed conversations and wrong files cost nothing", async () => {
  const sent = setAnswer(() => jsonAnswer(EMPTY));
  expect((await sendPhoto(randomUUID(), leak, "image/jpeg")).status).toBe(404);
  const unitId = await newUnit();
  const id = await startConversation(unitId);
  expect(await codeOf(await sendPhoto(id, leak, "image/png"))).toEqual([415, "image_type_mismatch"]);
  await submitReport(reportFor(unitId, { conversationId: id }));
  expect(await codeOf(await sendPhoto(id, leak, "image/jpeg"))).toEqual([409, "conversation_closed"]);
  expect(sent).toHaveLength(0);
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
    ["[demo-1] photo not read:", { reason, name: "APICallError", status: awsStatus, awsError: name }],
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
