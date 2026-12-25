import { randomUUID } from "node:crypto";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { POST } from "@/app/api/intake/route";
import { POST as report } from "@/app/api/reports/route";
import { AiCallError } from "@/ai/errors";
import * as model from "@/ai/model";
import { db } from "@/db/client";
import { newUnit, SAFE } from "./homes";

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
