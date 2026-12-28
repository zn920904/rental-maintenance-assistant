import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as report } from "@/app/api/reports/route";
import { AiCallError } from "@/ai/errors";
import * as model from "@/ai/model";
import { db } from "@/db/client";
import * as store from "@/db/conversations";
import { conversationMessages, conversations, reports } from "@/db/schema";
import { submitReport } from "@/db/tickets";
import { fakeBedrock, turnAnswer } from "../unit/fake-bedrock";
import { createWith, show, startConversation, takeTurn } from "./conversations";
import { newUnit, reportFor, SAFE } from "./homes";

const QUESTION = { kind: "question", message: "Which room?", quickReplies: ["Kitchen", "Bathroom"] };
const GAS = "I smell gas";

let calls: ReturnType<typeof setModel>["sent"];
function setModel(answer: () => Response | Promise<Response>) {
  const fake = fakeBedrock(answer);
  vi.spyOn(model, "getChatModel").mockResolvedValue(fake.chat);
  return fake;
}
// A model that answers only when the test says so
function slowModel() {
  let finish = () => {};
  const { sent } = setModel(() => new Promise((resolve) => (finish = () => resolve(turnAnswer(QUESTION)))));
  return { started: () => vi.waitFor(() => expect(sent).toHaveLength(1)), finish: () => finish() };
}

afterAll(() => db().$client.end());
beforeEach(() => {
  calls = setModel(() => turnAnswer(QUESTION)).sent;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const messagesOf = async (id: string) => (await (await show(id)).json()).messages;
const textsOf = async (id: string) => (await messagesOf(id)).map((m: { text: string }) => m.text);
const codeOf = async (res: Response) => [res.status, (await res.json()).type?.split(":").at(-1)];
const rowOf = async (id: string) => (await db().select().from(conversations).where(eq(conversations.id, id)))[0];
const ANSWER = "Which room?\n- Kitchen\n- Bathroom";

describe("the server remembers", () => {
  test("a new conversation needs a known unit and all safety answers", async () => {
    const res = await createWith({ unitId: await newUnit(), safety: SAFE });
    expect(res.status).toBe(201);
    const { id, emergency } = await res.json();
    expect(emergency).toBeNull();
    expect(res.headers.get("location")).toBe(`/api/conversations/${id}`);
    expect(await (await show(id)).json()).toEqual({ id, status: "open", messages: [] });
    expect((await createWith({ unitId: randomUUID(), safety: SAFE })).status).toBe(404);
    expect((await createWith({ unitId: await newUnit(), safety: {} })).status).toBe(422);
  });

  test("the model gets what the tenant saw, in order", async () => {
    const id = await startConversation();
    await takeTurn(id, "The tap drips");
    await takeTurn(id, "kitchen");
    expect(calls[1].messages.map((m) => [m.role, m.content[0].text.replace(/^<tenant_text_\w+>\n|\n<\/tenant_text_\w+>$/g, "")])).toEqual([
      ["user", "The tap drips"],
      ["assistant", ANSWER],
      ["user", "kitchen"],
    ]);
  });

  test("a reload shows the same conversation and nothing internal", async () => {
    const id = await startConversation();
    const { turn, messageId, replyTo } = await (await takeTurn(id, "The tap drips")).json();
    const messages = await messagesOf(id);
    expect(messages).toMatchObject([
      { id: replyTo, role: "tenant", text: "The tap drips", turn: null },
      { id: messageId, role: "assistant", text: ANSWER, turn, replyTo },
    ]);
    expect(Object.keys(messages[1]).sort()).toEqual(["createdAt", "id", "replyTo", "role", "text", "turn"]);
  });

  test("a dangerous answer brings the advice at once, without a message", async () => {
    const res = await createWith({ unitId: await newUnit(), safety: { ...SAFE, gas_smell: true } });
    expect((await res.json()).emergency).toEqual({
      category: "gas",
      safetyInstructions: [expect.stringContaining("Leave the home now")],
      safety: { ...SAFE, gas_smell: true },
    });
  });

  test("the safety answers from the start count in every turn", async () => {
    const id = await startConversation(undefined, { ...SAFE, flooding: true });
    expect(await (await takeTurn(id, "help")).json()).toMatchObject({ turn: { kind: "emergency" }, decidedBy: "rules" });
  });

  test("404 for an unknown or malformed conversation", async () => {
    for (const id of [randomUUID(), "x"]) {
      expect((await takeTurn(id, "tap")).status).toBe(404);
      expect((await show(id)).status).toBe(404);
    }
  });

  test("messages are ordered by number, not by time", async () => {
    const id = await startConversation();
    await store.addTenantMessage(id, randomUUID(), "first");
    await store.addTenantMessage(id, randomUUID(), "second");
    await db()
      .update(conversationMessages)
      .set({ createdAt: sql`now() + interval '1 hour'` })
      .where(sql`${conversationMessages.conversationId} = ${id} and ${conversationMessages.text} = 'first'`);
    expect(await textsOf(id)).toEqual(["first", "second"]);
  });
});

describe("sending a message again", () => {
  test("returns the stored answer without a second model call", async () => {
    const id = await startConversation();
    const clientMessageId = randomUUID();
    const first = await (await takeTurn(id, "The tap drips", { clientMessageId })).json();
    const again = await (await takeTurn(id, "The tap drips", { clientMessageId })).json();
    expect(first.replayed).toBe(false);
    expect(again).toEqual({ ...first, replayed: true, usage: null, steps: 0, toolsUsed: [] });
    expect(calls).toHaveLength(1);
    expect(await messagesOf(id)).toHaveLength(2);
  });

  test("with another text is refused", async () => {
    const id = await startConversation();
    const clientMessageId = randomUUID();
    await takeTurn(id, "The tap drips", { clientMessageId });
    expect(await codeOf(await takeTurn(id, "The door squeaks", { clientMessageId }))).toEqual([422, "request_id_reused"]);
    await expect(store.addTenantMessage(id, clientMessageId, "The door squeaks")).rejects.toThrow("different content");
  });

  test("answers a message that was stored but never answered", async () => {
    const id = await startConversation();
    const clientMessageId = randomUUID();
    const client = new AbortController();
    vi.spyOn(console, "info").mockImplementation(() => {});
    setModel(() => {
      queueMicrotask(() => client.abort());
      return new Promise<Response>(() => {});
    });
    expect((await takeTurn(id, "The tap drips", { clientMessageId, signal: client.signal })).status).toBe(499);
    expect(await textsOf(id)).toEqual(["The tap drips"]);

    setModel(() => turnAnswer(QUESTION));
    const res = await takeTurn(id, "The tap drips", { clientMessageId });
    expect(await res.json()).toMatchObject({ turn: { kind: "question" }, replayed: false });
    expect(await textsOf(id)).toEqual(["The tap drips", ANSWER]);
  });

  test("a form given because the model failed is an answer too", async () => {
    vi.spyOn(model, "getChatModel").mockRejectedValue(new AiCallError("throttled", { name: "APICallError" }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const id = await startConversation();
    const clientMessageId = randomUUID();
    await takeTurn(id, "The tap drips", { clientMessageId });
    const again = await (await takeTurn(id, "The tap drips", { clientMessageId })).json();
    expect(again).toMatchObject({ turn: { kind: "form" }, decidedBy: "fallback", replayed: true });
  });

  test("finds an answer that was stored after the first look", async () => {
    const id = await startConversation();
    const clientMessageId = randomUUID();
    await takeTurn(id, "The tap drips", { clientMessageId });
    vi.spyOn(store, "loadMessages").mockResolvedValueOnce([]);
    expect(await (await takeTurn(id, "The tap drips", { clientMessageId })).json()).toMatchObject({ replayed: true });
    expect(calls).toHaveLength(1);
  });
});

describe("one answer at a time", () => {
  test("a second tab is turned away and leaves nothing behind", async () => {
    const id = await startConversation();
    const { started, finish } = slowModel();
    const first = takeTurn(id, "The tap drips");
    await started();
    expect(await codeOf(await takeTurn(id, "The door squeaks"))).toEqual([409, "turn_running"]);
    finish();
    expect((await first).status).toBe(200);
    expect(await textsOf(id)).toEqual(["The tap drips", ANSWER]);
    expect(await rowOf(id)).toMatchObject({ leaseId: null, leaseUntil: null });
  });

  test("an emergency does not wait, and the slow older answer is dropped", async () => {
    const id = await startConversation();
    const { started, finish } = slowModel();
    const first = takeTurn(id, "The tap drips");
    await started();
    expect(await (await takeTurn(id, GAS)).json()).toMatchObject({ turn: { kind: "emergency" }, decidedBy: "rules" });
    finish();
    expect(await codeOf(await first)).toEqual([409, "turn_superseded"]);
    const texts = await textsOf(id);
    expect(texts.slice(0, 2)).toEqual(["The tap drips", GAS]);
    expect(texts).toHaveLength(3);
  });

  test("a retry of the older message after an emergency repeats the emergency", async () => {
    const id = await startConversation();
    const older = randomUUID();
    await store.addTenantMessage(id, older, "The tap drips");
    await takeTurn(id, GAS);
    const res = await takeTurn(id, "The tap drips", { clientMessageId: older });
    expect(await res.json()).toMatchObject({ turn: { kind: "emergency" }, decidedBy: "rules" });
    expect(calls).toHaveLength(0);
  });

  test("an unanswered message is not answered after a newer one", async () => {
    const id = await startConversation();
    const older = randomUUID();
    await store.addTenantMessage(id, older, "The tap drips");
    await takeTurn(id, "kitchen");
    const res = await takeTurn(id, "The tap drips", { clientMessageId: older });
    expect(await codeOf(res)).toEqual([409, "turn_superseded"]);
    expect(calls).toHaveLength(1);
  });

  test("a lease blocks others until it is given back or expires", async () => {
    const id = await startConversation();
    const first = await store.takeLease(id, 60_000);
    expect(await store.takeLease(id, 60_000)).toBeNull();
    await store.releaseLease(id, first!);
    const second = await store.takeLease(id, -1);
    const third = await store.takeLease(id, 60_000);
    expect(third).not.toBeNull();
    // The late owner must not free the lease of the next one.
    await store.releaseLease(id, second!);
    expect((await rowOf(id)).leaseId).toBe(third);
  });

  test("the lease lasts longer than the model may take", async () => {
    const id = await startConversation();
    const { started, finish } = slowModel();
    const turn = takeTurn(id, "The tap drips");
    await started();
    const left = (await rowOf(id)).leaseUntil!.getTime() - Date.now();
    finish();
    await turn;
    expect(left).toBeGreaterThan(15_000);
    expect(left).toBeLessThan(25_000);
  });

  test("an answer is stored only by the owner of the lease, and only behind the newest message", async () => {
    const id = await startConversation();
    const question = await store.addTenantMessage(id, randomUUID(), "The tap drips");
    const turn = { kind: "form" as const, report: { category: null, room: null, description: "x", safety: SAFE } };
    const details = { modelId: null, promptVersion: null, usage: null, steps: 0, toolsUsed: [] };
    const answer = { question, text: "form", result: { turn, decidedBy: "fallback" as const, ...details } };
    const lost = await store.takeLease(id, -1);
    const lease = await store.takeLease(id, 60_000);
    await expect(store.saveAnswer(answer, lost)).rejects.toThrow("newer message");
    await store.addTenantMessage(id, randomUUID(), "kitchen");
    await expect(store.saveAnswer(answer, lease)).rejects.toThrow("newer message");
    // Two emergencies can finish together. The second one gets the answer of the first.
    const both = await Promise.all([store.saveAnswer(answer, null), store.saveAnswer(answer, null)]);
    expect(both.map((b) => b.created).sort()).toEqual([false, true]);
    expect(both[0].message.id).toBe(both[1].message.id);
  });

  test("a failure while storing the message gives the lease back", async () => {
    const id = await startConversation();
    vi.spyOn(store, "addTenantMessage").mockRejectedValueOnce(new Error("connection lost"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await takeTurn(id, "The tap drips")).status).toBe(500);
    expect((await takeTurn(id, "The tap drips")).status).toBe(200);
  });
});

describe("a sent report closes the conversation", () => {
  const post = (body: unknown) =>
    report(
      new Request("http://test.local/api/reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      {},
    );

  test("the report points to it, and only old answers and dangers are answered after that", async () => {
    const unitId = await newUnit();
    const conversationId = await startConversation(unitId);
    const clientMessageId = randomUUID();
    await takeTurn(conversationId, "The tap drips", { clientMessageId });
    const body = { ...reportFor(unitId), conversationId };
    expect((await post(body)).status).toBe(201);
    expect((await post({ ...body, conversationId: conversationId.toUpperCase() })).status).toBe(200);
    const [row] = await db().select().from(reports).where(eq(reports.conversationId, conversationId));
    expect(row.clientRequestId).toBe(body.clientRequestId);
    expect((await (await show(conversationId)).json()).status).toBe("reported");

    expect(await codeOf(await takeTurn(conversationId, "Any news?"))).toEqual([409, "conversation_closed"]);
    const old = await takeTurn(conversationId, "The tap drips", { clientMessageId: clientMessageId.toUpperCase() });
    expect(await old.json()).toMatchObject({ replayed: true });
    expect(await (await takeTurn(conversationId, GAS)).json()).toMatchObject({ turn: { kind: "emergency" } });
    // The danger is known by now. Small talk after it is still refused.
    expect((await takeTurn(conversationId, "Any news?")).status).toBe(409);
  });

  test("a conversation of another home is unknown, and nothing is stored", async () => {
    const conversationId = await startConversation();
    const unitId = await newUnit();
    await expect(submitReport(reportFor(unitId, { conversationId }))).rejects.toThrow("conversation not found");
    expect((await rowOf(conversationId)).status).toBe("open");
    expect(await db().select().from(reports).where(eq(reports.unitId, unitId))).toEqual([]);
  });

  test("a possible duplicate leaves the conversation open", async () => {
    const unitId = await newUnit();
    await submitReport(reportFor(unitId));
    const conversationId = await startConversation(unitId);
    expect((await post({ ...reportFor(unitId), conversationId })).status).toBe(409);
    expect((await rowOf(conversationId)).status).toBe("open");
  });

  test("the same report id with another conversation is another report", async () => {
    const unitId = await newUnit();
    const input = reportFor(unitId);
    await submitReport(input);
    const conversationId = await startConversation(unitId);
    await expect(submitReport({ ...input, conversationId })).rejects.toThrow("different content");
  });
});

test("the database refuses an answer without a question", async () => {
  const conversationId = await startConversation();
  const values = { conversationId, role: "assistant" as const, text: "forged" };
  await expect(db().insert(conversationMessages).values(values)).rejects.toMatchObject({
    cause: { constraint: "conversation_messages_shape" },
  });
});
