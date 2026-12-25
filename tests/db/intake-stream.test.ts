import { randomUUID } from "node:crypto";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { POST as postJson } from "@/app/api/intake/route";
import { POST } from "@/app/api/intake/stream/route";
import * as model from "@/ai/model";
import { db } from "@/db/client";
import { fakeBedrock } from "../unit/fake-bedrock";
import { newUnit, SAFE } from "./homes";

afterAll(() => db().$client.end());
afterEach(() => {
  vi.restoreAllMocks();
});

async function request(text: string, change = {}, signal?: AbortSignal) {
  const body = { unitId: await newUnit(), safety: SAFE, messages: [{ role: "tenant", text }], ...change };
  return new Request("http://test.local/api/intake/stream", {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": "demo-1" },
    body: JSON.stringify(body),
    signal,
  });
}
const events = async (res: Response) =>
  (await res.text())
    .split("\n\n")
    .filter(Boolean)
    .map((frame) => {
      const [event, data] = frame.split("\n");
      return { event: event.replace("event: ", ""), data: JSON.parse(data.replace("data: ", "")) };
    });

test("growing text, then the same result as the JSON route", async () => {
  const text = "The kitchen tap drips";
  const all = await events(await POST(await request(text), {}));
  const partials = all.filter((e) => e.event === "partial").map((e) => e.data.message);
  expect(partials.length).toBeGreaterThan(2);
  expect(all.map((e) => e.event)).toEqual([...partials.map(() => "partial"), "final"]);
  const { data } = all.at(-1)!;
  expect(data.turn.message).toBe(partials.at(-1));
  expect(data).toEqual(await (await postJson(await request(text), {})).json());
});

test("an emergency found by the rules is one final event", async () => {
  const all = await events(await POST(await request("I smell gas"), {}));
  expect(all).toMatchObject([{ event: "final", data: { decidedBy: "rules", turn: { kind: "emergency" } } }]);
});

test("bad requests keep their ordinary status", async () => {
  expect((await POST(await request("tap", { messages: [] }), {})).status).toBe(422);
  expect((await POST(await request("tap", { unitId: randomUUID() }), {})).status).toBe(404);
});

test("our own bug becomes an error event without details", async () => {
  vi.spyOn(model, "getChatModel").mockRejectedValue(new TypeError("555-0100 is undefined"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await POST(await request("tap"), {});
  expect(res.status).toBe(200); // already sent when the bug appeared
  const all = await events(res);
  expect(all).toMatchObject([{ event: "error", data: { status: 500, requestId: "demo-1" } }]);
  expect(log.mock.calls[0][0]).toContain("[demo-1]");
  expect(JSON.stringify([all, log.mock.calls])).not.toContain("555-0100");
});

test("a tenant who leaves is one info line, not a warning or an error", async () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await POST(await request("The kitchen tap drips"), {});
  const reader = res.body!.getReader();
  await reader.read();
  await reader.cancel();
  await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
  expect(info.mock.calls[0][0]).toBe("[demo-1] POST /api/intake/stream client left, model call cancelled");

  // The JSON route stops the model as well.
  const client = new AbortController();
  const { chat } = fakeBedrock(() => {
    queueMicrotask(() => client.abort());
    return new Promise<Response>(() => {});
  });
  vi.spyOn(model, "getChatModel").mockResolvedValue(chat);
  const answer = await postJson(await request("The kitchen tap drips", {}, client.signal), {});
  expect(answer.status).toBe(499);
  expect(warn).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
