import { afterEach, describe, expect, test, vi } from "vitest";
import { AiCallError } from "@/ai/errors";

// The real provider for the Claude API with a fake network, so requests are built, retried and
// parsed as in production.

type Sent = {
  model: string;
  system: { text: string; cache_control?: unknown }[];
  messages: { role: string; content: { type: string; text?: string; content?: string }[] }[];
  tools: { name: string }[];
  tool_choice?: unknown;
  output_config?: unknown;
  stream?: boolean;
};

const KEY = "sk-ant-not-a-real-key";
const QUESTION = { kind: "question", message: "Which room is it in?", quickReplies: [] };
const DRAFT = { kind: "draft", category: "plumbing", room: "kitchen", problem: "The tap drips", relatedTicket: null };
const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };

const usage = { input_tokens: 900, output_tokens: 70 };
const toolUse = (name: string, input: unknown) =>
  Response.json({ id: "m1", type: "message", role: "assistant", model: "m", stop_reason: "tool_use", stop_sequence: null, usage, content: [{ type: "tool_use", id: "t1", name, input }] });
const failure = (status: number, type: string, message = "from the fake server") =>
  Response.json({ type: "error", error: { type, message } }, { status, headers: { "retry-after-ms": "5" } });
const stream = (events: { type: string }[]) =>
  new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const start = { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage } };

async function run(answer: (call: number) => Response, { onText, mode = "jsonTool" }: { onText?: (text: string) => void; mode?: string } = {}) {
  const sent: { url: string; headers: Headers; body: Sent }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return answer(sent.length);
  });
  vi.stubEnv("AI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", KEY);
  vi.stubEnv("AI_OUTPUT_MODE", mode);
  // Set by another tool on the same computer
  vi.stubEnv("ANTHROPIC_BASE_URL", "https://proxy.example/v1");
  vi.resetModules();
  const { getChatModel } = await import("@/ai/model");
  const { runIntake } = await import("@/ai/intake");
  const failures: AiCallError[] = [];
  const result = await runIntake(
    { messages: [{ role: "tenant", text: "The kitchen tap drips" }], safety: SAFE, home: { jurisdiction: "US-CA", timeZone: "America/Los_Angeles" } },
    getChatModel,
    { findTickets: async () => [], onAiFailure: (f) => failures.push(f), onText },
  );
  return { ...result, sent, failures: failures.map((f) => f.toLog()) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

test("a lookup, then a draft, and the cost of both", async () => {
  const { turn, sent, modelId, ...rest } = await run((call) => (call === 1 ? toolUse("findTickets", { category: "plumbing" }) : toolUse("json", { turn: DRAFT })));
  expect(turn).toMatchObject({ kind: "draft", report: { category: "plumbing", room: "kitchen", description: "The kitchen tap drips" } });
  expect(rest).toMatchObject({ decidedBy: "model", steps: 2, toolsUsed: ["findTickets"], usage: { inputTokens: 1800, outputTokens: 140 } });
  expect(modelId).toBe("claude-haiku-4-5-20251001");
  expect(sent.map(({ url }) => url)).toEqual(Array(2).fill("https://api.anthropic.com/v1/messages"));
  expect(sent[0].headers.get("x-api-key")).toBe(KEY);
  expect(sent[0].body.model).toBe(modelId);
  expect(sent[0].body.tools.map((t) => t.name)).toEqual(["findTickets", "json"]);
  expect(sent[0].body.system[0].cache_control).toEqual({ type: "ephemeral", ttl: "5m" });
});

test("the answer can arrive word by word", async () => {
  const pieces = JSON.stringify({ turn: QUESTION }).match(/.{1,6}/g)!;
  const texts: string[] = [];
  const answer = () =>
    stream([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } as { type: string },
      ...pieces.map((text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
      { type: "content_block_stop", index: 0 } as { type: string },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 70 } } as { type: string },
      { type: "message_stop" },
    ]);
  const { turn, sent } = await run(answer, { onText: (text) => texts.push(text), mode: "outputFormat" });
  expect(turn.kind).toBe("question");
  expect(sent[0].body.stream).toBe(true);
  expect(sent[0].body.output_config).toBeDefined();
  expect(texts.length).toBeGreaterThan(1);
});

describe("a tenant can report when the Claude API fails", () => {
  test.each([
    [401, "authentication_error", "access_denied"],
    [402, "billing_error", "no_credit"],
    [404, "not_found_error", "access_denied"],
    [400, "invalid_request_error", "bad_request"],
    [429, "rate_limit_error", "throttled"],
    [529, "overloaded_error", "upstream_error"],
  ])("%i %s", async (status, type, reason) => {
    const { turn, failures } = await run(() => failure(status, type, "The kitchen tap drips"));
    expect(turn.kind).toBe("form");
    // Nothing of the message, because it can quote the request
    expect(failures).toEqual([{ reason, name: "APICallError", status, apiError: type }]);
  });

  test("no money left is not a wrong request", async () => {
    const { failures } = await run(() => failure(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."));
    expect(failures).toMatchObject([{ reason: "no_credit", status: 400 }]);
  });

  test("a failure in the middle of the answer", async () => {
    const print = vi.spyOn(console, "error").mockImplementation(() => {});
    const { turn, failures } = await run(() => stream([start, { type: "error", error: { type: "overloaded_error", message: "x" } } as { type: string }]), { onText: () => {} });
    expect(turn.kind).toBe("form");
    expect(failures).toMatchObject([{ reason: "upstream_error" }]);
    expect(print).not.toHaveBeenCalled();
  });
});
