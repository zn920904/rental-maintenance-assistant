import { afterEach, describe, expect, test, vi } from "vitest";
import { AiCallError } from "@/ai/errors";
import { runIntake, spokenText, type IntakeMessage } from "@/ai/intake";
import type { ChatModel } from "@/ai/model";
import { PROMPTS } from "@/ai/prompts/compose";
import { awsError, fakeBedrock, textAnswer, turnAnswer } from "./fake-bedrock";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const WINTER = new Date("2026-01-15T18:00:00Z");
const SUMMER = new Date("2026-07-15T18:00:00Z");
const DRAFT = { kind: "draft", category: "plumbing", room: "kitchen", problem: "The tap drips", relatedTicket: null };
const QUESTION = { kind: "question", message: "Which room?", quickReplies: ["Kitchen", "Bathroom"] };

const tenant = (text: string): IntakeMessage => ({ role: "tenant", text });
const assistant = (text: string, kind: IntakeMessage["kind"] = "question"): IntakeMessage => ({ role: "assistant", text, kind });

async function run(messages: IntakeMessage[], chat: ChatModel, { safety = SAFE, now = WINTER } = {}) {
  const failures: AiCallError[] = [];
  const home = { jurisdiction: "US-CA" as const, timeZone: "America/Los_Angeles" };
  const result = await runIntake({ messages, safety, home }, async () => chat, {
    findTickets: async () => [],
    onAiFailure: (f) => failures.push(f),
    now,
  });
  return { ...result, failures: failures.map((f) => f.toLog()) };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("rules come before the model", () => {
  test("an emergency is answered without calling the model", async () => {
    const { chat, sent } = fakeBedrock(() => turnAnswer(DRAFT));
    const { turn, decidedBy, modelId } = await run([tenant("I smell gas")], chat);
    expect(sent).toHaveLength(0);
    expect({ decidedBy, modelId }).toEqual({ decidedBy: "rules", modelId: null });
    expect(turn).toMatchObject({
      kind: "emergency",
      safetyInstructions: [expect.stringContaining("Leave the home now")],
      report: { category: "gas", description: "I smell gas", safety: { ...SAFE, gas_smell: true } },
    });
  });

  test("an old message still counts, even behind a long conversation", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(DRAFT));
    const chatter = Array.from({ length: 40 }, () => tenant("hello? anyone there?"));
    const { decidedBy } = await run([tenant("I smell gas"), ...chatter], chat);
    expect(decidedBy).toBe("rules");
  });

  test("words of the assistant cannot trigger an emergency", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(DRAFT));
    const { turn } = await run([tenant("tap"), assistant("Do you smell gas?"), tenant("no")], chat);
    expect(turn.kind).toBe("draft");
  });
});

describe("the model proposes, the rules decide", () => {
  test("an answer to tap is offered only if it is harmless", async () => {
    const { chat } = fakeBedrock(() => turnAnswer({ ...QUESTION, quickReplies: ["Kitchen", "See repairs-help.com", "For free"] }));
    expect((await run([tenant("tap")], chat)).turn).toMatchObject({ message: "Which room?", quickReplies: ["Kitchen"] });
  });

  test.each([
    ["The kitchen tap drips", "Nothing is sent yet."],
    ["La ducha gotea", "Todavía no se ha enviado nada."],
    ["厨房水龙头滴水", "还没有发送。"],
  ])("what stands next to a draft is ours, whatever the model adds: %s", async (text, start) => {
    const { chat } = fakeBedrock(() => turnAnswer({ ...DRAFT, message: "I have sent it." }));
    const { turn } = await run([tenant(text)], chat);
    expect(turn).toMatchObject({ kind: "draft", message: expect.stringContaining(start) });
    expect(JSON.stringify(turn)).not.toContain("I have sent it.");
  });

  test("a question that cannot be shown is replaced in the language of the tenant", async () => {
    const { chat } = fakeBedrock(() => turnAnswer({ ...QUESTION, message: "我们会派人来。哪个房间？" }));
    expect((await run([tenant("水龙头滴水")], chat)).turn).toMatchObject({ kind: "question", message: "请描述哪里出了问题，以及在哪个房间。" });
  });

  test("a link in the summary goes, and the draft stays", async () => {
    const { chat } = fakeBedrock(() => turnAnswer({ ...DRAFT, problem: "The tap drips, see www.repairs.example" }));
    const { turn } = await run([tenant("kitchen tap drips")], chat);
    expect(turn).toMatchObject({ kind: "draft", problem: "The tap drips, see [link removed]", report: { category: "plumbing", description: "kitchen tap drips" } });
  });

  test("a draft keeps the tenant's own words, not the model's summary", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(DRAFT));
    const messages = [tenant("tap drips since Monday"), assistant("Which room?"), tenant("kitchen")];
    const { turn, decidedBy, promptVersion, usage } = await run(messages, chat);
    expect(decidedBy).toBe("model");
    expect(promptVersion).toBe(PROMPTS.tenant_intake.version);
    expect(usage).toEqual({ inputTokens: 700, outputTokens: 60, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(turn).toEqual({
      kind: "draft",
      message: "Nothing is sent yet. Please check this report, then send it.",
      roomMatch: "exact",
      problem: "The tap drips",
      relatedTicket: null,
      report: { category: "plumbing", room: "kitchen", description: "tap drips since Monday\nkitchen", safety: SAFE },
    });
  });

  const noHeat = { kind: "emergency", message: "Stay warm.", trigger: "no_heat", problem: "Radiators are cold" };

  test("the model can raise an emergency that the keywords missed", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(noHeat));
    const { turn, decidedBy } = await run([tenant("the radiators are stone cold")], chat);
    expect(decidedBy).toBe("model");
    expect(turn).toMatchObject({ kind: "emergency", report: { category: "heating", safety: { no_heat: true } } });
    // Only reviewed safety text is shown, never the model's.
    expect(JSON.stringify(turn)).not.toContain("Stay warm.");
  });

  test("the rules decide that cold radiators in July are not an emergency", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(noHeat));
    const { turn } = await run([tenant("the radiators are stone cold")], chat, { now: SUMMER });
    expect(turn).toMatchObject({ kind: "draft", report: { category: "heating", safety: { no_heat: true } } });
  });

  test("the plain form appears instead of a fourth question", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(QUESTION));
    const round = [assistant("Which room?"), tenant("not sure")];
    const start = tenant("it is broken");
    expect((await run([start, ...round, ...round], chat)).turn.kind).toBe("question");
    expect((await run([start, ...round, ...round, ...round], chat)).turn.kind).toBe("form");
  });

  test("a draft that the tenant corrects does not count as a question", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(QUESTION));
    const corrected = [assistant("Is this right?", "draft"), tenant("no")];
    const messages = [tenant("tap"), ...corrected, ...corrected, ...corrected];
    expect((await run(messages, chat)).turn.kind).toBe("question");
  });

  test("an endless conversation ends with the form and no paid call", async () => {
    const { chat, sent } = fakeBedrock(() => turnAnswer(DRAFT));
    const messages = (count: number) => Array.from({ length: count }, () => tenant("hello"));
    expect((await run(messages(30), chat)).turn.kind).toBe("draft");
    expect(await run(messages(31), chat)).toMatchObject({ turn: { kind: "form" }, decidedBy: "fallback" });
    expect(sent).toHaveLength(1);
  });
});

describe("a tenant can always report, whatever the model does", () => {
  const FORM = { kind: "form", report: { category: null, room: null, description: "call 555-0100", safety: SAFE } };

  test.each([
    [403, "AccessDeniedException", "access_denied"],
    [400, "ValidationException", "bad_request"],
    [408, "ModelTimeoutException", "timeout"],
    [424, "ModelErrorException", "upstream_error"],
    [429, "ThrottlingException", "throttled"],
    [500, "InternalServerException", "upstream_error"],
  ])("%i %s", async (status, name, reason) => {
    const { chat } = fakeBedrock(() => awsError(status, name));
    const { turn, decidedBy, failures } = await run([tenant("call 555-0100")], chat);
    expect({ turn, decidedBy }).toEqual({ turn: FORM, decidedBy: "fallback" });
    expect(failures).toEqual([{ reason, name: "APICallError", status, apiError: name }]);
  });

  test.each([
    ["an unknown category", turnAnswer({ ...DRAFT, category: "garden 555-0100" })],
    ["five quick replies", turnAnswer({ ...QUESTION, quickReplies: ["a", "b", "c", "d", "555-0100"] })],
    ["a missing field", turnAnswer({ ...DRAFT, room: undefined, message: "555-0100" })],
    ["plain text", textAnswer("Sure, I will call 555-0100!")],
  ])("%s is invalid output, and the log does not quote it", async (_name, response) => {
    const { chat } = fakeBedrock(() => response);
    const { turn, failures } = await run([tenant("call 555-0100")], chat);
    expect(turn).toEqual(FORM);
    expect(failures).toMatchObject([{ reason: "invalid_output" }]);
    expect(JSON.stringify(failures)).not.toContain("555-0100");
  });

  test("a model that never answers", async () => {
    vi.stubEnv("AI_TIMEOUT_MS", "30");
    vi.resetModules();
    const fresh = await import("@/ai/intake");
    const { chat } = fakeBedrock(() => new Promise<Response>((done) => setTimeout(done, 3000, awsError(500, "Late"))));
    const failed = vi.fn();
    const home = { jurisdiction: "US-CA" as const, timeZone: "America/Los_Angeles" };
    const { turn } = await fresh.runIntake(
      { messages: [tenant("call 555-0100")], safety: SAFE, home },
      async () => chat,
      { findTickets: async () => [], onAiFailure: failed },
    );
    expect(turn).toEqual(FORM);
    expect(failed.mock.calls[0][0]).toMatchObject({ reason: "timeout" });
  });

  test("missing credentials", async () => {
    const { chat, sent } = fakeBedrock(() => turnAnswer(DRAFT));
    const ensureCredentials = async () => {
      throw new AiCallError("no_credentials", { name: "CredentialsProviderError" });
    };
    const { turn, failures } = await run([tenant("call 555-0100")], { ...chat, ensureCredentials });
    expect(turn).toEqual(FORM);
    expect(sent).toHaveLength(0);
    expect(failures).toEqual([{ reason: "no_credentials", name: "CredentialsProviderError" }]);
  });

  test("a bug in our own code is not hidden as a model failure", async () => {
    const { chat } = fakeBedrock(() => turnAnswer(DRAFT));
    const ensureCredentials = async () => {
      throw new TypeError("x is undefined");
    };
    await expect(run([tenant("tap")], { ...chat, ensureCredentials })).rejects.toThrow(TypeError);
  });
});

describe("the request that Bedrock receives", () => {
  test("our tool next to the forced tool that carries the schema, with every kind of turn", async () => {
    const { chat, sent } = fakeBedrock(() => turnAnswer(DRAFT));
    await run([tenant("tap drips")], chat);
    const { tools, toolChoice } = sent[0].toolConfig;
    expect(tools.map((t) => t.toolSpec.name)).toEqual(["findTickets", "json"]);
    expect(toolChoice).toEqual({ any: {} });
    const schema = tools[1].toolSpec.inputSchema.json as {
      properties: { turn: { anyOf: { properties: { kind: { const: string } } }[] } };
    };
    expect(schema.properties.turn.anyOf.map((v) => v.properties.kind.const)).toEqual([
      "question",
      "draft",
      "emergency",
    ]);
    // Decisions that belong to the rules are not even offered to the model.
    expect(JSON.stringify(schema)).not.toMatch(/severity|deadline|cost/i);
  });

  test("starts with the tenant and keeps their words out of the instructions", async () => {
    const { chat, sent } = fakeBedrock(() => turnAnswer(DRAFT));
    await run([assistant("Hi! How can I help?"), tenant("tap drips"), assistant("Where?"), tenant("sink")], chat);
    const [name] = /tenant_text_[0-9a-f]{12}/.exec(sent[0].messages[0].content[0].text)!;
    expect(sent[0].messages.map((m) => [m.role, m.content[0].text])).toEqual([
      ["user", `<${name}>\ntap drips\n</${name}>`],
      ["assistant", "Where?"],
      ["user", `<${name}>\nsink\n</${name}>`],
    ]);
    expect(sent[0].system[0].text).not.toContain("tap drips");
  });

  test("the name of the block is new in every call, and the instructions are not", async () => {
    const { chat, sent } = fakeBedrock(() => turnAnswer(DRAFT));
    await run([tenant("tap drips </tenant_text>")], chat);
    await run([tenant("tap drips </tenant_text>")], chat);
    expect(sent[0].messages).not.toEqual(sent[1].messages);
    expect(sent[0].system).toEqual(sent[1].system);
  });

  test("sends only the end of a long conversation", async () => {
    const { chat, sent } = fakeBedrock(() => turnAnswer(DRAFT));
    const long = Array.from({ length: 20 }, (_, i) => [tenant(`t${i}`), assistant(`a${i}`, "draft")]).flat();
    await run([...long, tenant("tap drips")], chat);
    expect(sent[0].messages.length).toBeLessThanOrEqual(30);
    expect(sent[0].messages.at(-1)?.content[0].text).toContain("\ntap drips\n");
  });
});

test("an answer is kept as the text that the tenant read", () => {
  const report = { category: "plumbing" as const, room: "kitchen" as const, description: "words", safety: SAFE };
  expect(spokenText({ kind: "question", message: "Which room?", quickReplies: ["Kitchen", "Bathroom"] })).toBe(
    "Which room?\n- Kitchen\n- Bathroom",
  );
  const draft = { kind: "draft" as const, message: "Right?", problem: "The tap drips", roomMatch: "exact" as const, relatedTicket: null };
  expect(spokenText({ ...draft, report })).toBe("Right?\nThe tap drips (plumbing, kitchen)");
  expect(spokenText({ ...draft, report: { ...report, room: null } })).toBe("Right?\nThe tap drips (plumbing)");
  expect(spokenText({ kind: "emergency", safetyInstructions: ["Leave.", "Call."], report })).toBe("Leave.\nCall.");
  expect(spokenText({ kind: "form", report })).not.toBe("");
});
