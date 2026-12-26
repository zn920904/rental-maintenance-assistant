import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { POST } from "@/app/api/intake/route";
import { POST as report } from "@/app/api/reports/route";
import { AiCallError } from "@/ai/errors";
import * as model from "@/ai/model";
import { db } from "@/db/client";
import { reports } from "@/db/schema";
import { RequestIdReusedError } from "@/domain/errors";
import * as store from "@/db/tickets";
import { fakeBedrock, toolAnswer, turnAnswer } from "../unit/fake-bedrock";
import { newUnit, reportFor, SAFE } from "./homes";

afterAll(() => db().$client.end());
afterEach(() => {
  vi.restoreAllMocks();
});

const post = (body: unknown, headers = {}) =>
  new Request("http://test.local/api/intake", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const say = async (text: string, change = {}) =>
  POST(post({ unitId: await newUnit(), safety: SAFE, messages: [{ role: "tenant", text }], ...change }), {});

test.each([
  ["It is broken", "question", "model"],
  ["The kitchen tap drips", "draft", "model"],
  ["Something is melting behind the wall", "emergency", "model"],
  ["Sparks from the outlet", "emergency", "rules"],
])("%s -> %s by the %s", async (text, kind, decidedBy) => {
  const res = await say(text);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ turn: { kind }, decidedBy });
});

test.each(["The kitchen tap drips", "Something is melting behind the wall"])(
  "the prepared report can be sent as it is: %s",
  async (text) => {
    const unitId = await newUnit();
    const { turn } = await (await say(text, { unitId })).json();
    const res = await report(post({ unitId, clientRequestId: randomUUID(), ...turn.report }), {});
    expect(res.status).toBe(201);
    const { ticket } = await res.json();
    expect(ticket.severity).toBe(turn.kind === "emergency" ? "emergency" : "routine");
    expect(ticket.reports[0].description).toBe(text);
  },
);

test("without the model the answer is the form, and the log has the request id but no tenant text", async () => {
  vi.spyOn(model, "getChatModel").mockRejectedValue(new AiCallError("throttled", { name: "APICallError" }));
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const unitId = await newUnit();
  const body = { unitId, safety: SAFE, messages: [{ role: "tenant", text: "call 555-0100" }] };
  const res = await POST(post(body, { "x-request-id": "demo-1" }), {});
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ turn: { kind: "form" }, decidedBy: "fallback" });
  expect(log.mock.calls).toEqual([
    ["[demo-1] intake continues without the model:", { reason: "throttled", name: "APICallError" }],
  ]);
});

test("404 for an unknown unit, 422 when there is nothing to answer", async () => {
  expect((await say("tap", { unitId: randomUUID() })).status).toBe(404);
  expect((await say("tap", { messages: [] })).status).toBe(422);
  expect((await say("tap", { messages: [{ role: "assistant", text: "Hi" }] })).status).toBe(422);
});

describe("tickets that already exist in the home", () => {
  const { submitReport, closeTicket, relatedTickets } = store;
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  test("an open ticket is suggested, and joining it opens no second one", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId, { description: "Leak, call 555-0100" }));
    const answer = await (await say("The kitchen tap drips", { unitId })).json();
    expect(answer).toMatchObject({
      turn: { relatedTicket: { id: ticketId, status: "open" } },
      toolsUsed: ["findTickets"],
      steps: 2,
    });
    // Another person wrote the first report.
    expect(JSON.stringify(answer)).not.toContain("555-0100");

    const body = { unitId, clientRequestId: randomUUID(), ...answer.turn.report, sameAs: ticketId };
    const { ticket } = await (await report(post(body), {})).json();
    expect(ticket.id).toBe(ticketId);
    expect(ticket.reports).toHaveLength(2);
  });

  test("only this home, this trade, and open or recently resolved", async () => {
    const unitId = await newUnit();
    const open = (change = {}, at = new Date()) => submitReport(reportFor(unitId, { sameAs: "none", ...change }), at);
    const old = await open({}, daysAgo(200));
    await closeTicket(old.ticketId, "resolved", daysAgo(120));
    const recent = await open({}, daysAgo(60));
    await closeTicket(recent.ticketId, "resolved", daysAgo(50));
    const cancelled = await open({}, daysAgo(10));
    await closeTicket(cancelled.ticketId, "cancelled", daysAgo(9));
    const longOpen = await open({}, daysAgo(300));
    await open({ category: "appliance" });
    await submitReport(reportFor(await newUnit()));

    const found = await relatedTickets(unitId, "plumbing");
    expect(found.map((t) => t.id)).toEqual([longOpen.ticketId, recent.ticketId]);
    expect(Object.keys(found[0]).sort()).toEqual(["closedAt", "id", "openedAt", "rooms", "status"]);
  });

  test("a ticket lists the rooms of all its reports", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId, { room: "kitchen" }));
    for (const room of ["basement", "kitchen", null] as const) {
      await submitReport(reportFor(unitId, { room, sameAs: ticketId }));
    }
    const [ticket] = await relatedTickets(unitId, "plumbing");
    expect([...ticket.rooms].sort()).toEqual(["basement", "kitchen"]);
    expect((await store.getTicket(ticketId)).reports.map((r) => r.room)).toContain("basement");
  });

  test("a report without a room keeps the hash it had before rooms existed", async () => {
    const { reportId } = await submitReport(reportFor(await newUnit(), { room: null }));
    const [row] = await db().select().from(reports).where(eq(reports.id, reportId));
    // Otherwise a retry that is on its way during a deployment would be refused.
    const before = JSON.stringify(["plumbing", "The kitchen tap drips", false, false, false, false, false, null]);
    expect(row.fingerprint).toBe(createHash("sha256").update(before).digest("hex"));
  });

  test("a retry with another room is another report", async () => {
    const input = reportFor(await newUnit(), { room: "kitchen" });
    await submitReport(input);
    expect((await submitReport(input)).created).toBe(false);
    await expect(submitReport({ ...input, room: "bathroom" })).rejects.toThrow(RequestIdReusedError);
  });

  test("a failed search is kept from the model and the log, and the draft still arrives", async () => {
    vi.spyOn(store, "relatedTickets").mockRejectedValue(new Error("select ... 555-0100"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const draft = { kind: "draft", message: "OK?", category: "plumbing", room: null, problem: "Tap", relatedTicket: null };
    const { chat, sent } = fakeBedrock((call) =>
      call === 1 ? toolAnswer("findTickets", { category: "plumbing" }) : turnAnswer(draft),
    );
    vi.spyOn(model, "getChatModel").mockResolvedValue(chat);
    const { turn } = await (await say("The kitchen tap drips")).json();
    expect(turn).toMatchObject({ kind: "draft", relatedTicket: null });
    expect(JSON.stringify(sent[1])).toContain("available");
    expect(JSON.stringify(sent[1])).not.toContain("555-0100");
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("555-0100");
  });
});
