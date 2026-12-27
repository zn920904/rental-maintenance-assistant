import { afterEach, describe, expect, test, vi } from "vitest";
import type { AiCallError } from "@/ai/errors";
import { runIntake, type IntakeMessage } from "@/ai/intake";
import * as config from "@/config/env";
import { CancelledError } from "@/domain/errors";
import { awsError, exception, fakeBedrock, streamAnswer, turnFrames } from "./fake-bedrock";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const MESSAGE = "Is this right? 水龙头在滴水 café";
const DRAFT = { kind: "draft", message: MESSAGE, category: "plumbing", room: null, problem: "The tap drips", relatedTicket: null };
const QUESTION = { kind: "question", message: "Which room?", quickReplies: [] };
const settings = config.env();

type Mode = "jsonTool" | "outputFormat";
type Change = { mode?: Mode; timeout?: number; signal?: AbortSignal; messages?: IntakeMessage[]; onText?: () => void };

async function run(answer: () => Response, change: Change = {}) {
  const { mode = "outputFormat", timeout = 5000, signal, messages, onText } = change;
  vi.spyOn(config, "env").mockReturnValue({ ...settings, AI_OUTPUT_MODE: mode, AI_TIMEOUT_MS: timeout });
  const texts: string[] = [];
  const failures: AiCallError[] = [];
  const fake = fakeBedrock(answer);
  const result = await runIntake(
    {
      messages: messages ?? [{ role: "tenant", text: "call 555-0100" }],
      safety: SAFE,
      home: { jurisdiction: "US-CA", timeZone: "America/Los_Angeles" },
    },
    async () => fake.chat,
    {
      findTickets: async () => [],
      signal,
      onAiFailure: (f) => failures.push(f),
      onText: (text) => {
        texts.push(text);
        onText?.();
      },
      now: new Date("2026-01-15T18:00:00Z"),
    },
  );
  return { ...result, texts, failures: failures.map((f) => f.toLog()) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the message appears while it is written", () => {
  test("outputFormat: the text grows and ends as the checked message", async () => {
    const { turn, texts, usage } = await run(() => streamAnswer(turnFrames(DRAFT, "outputFormat")));
    expect(turn).toMatchObject({ kind: "draft", message: MESSAGE });
    expect(usage).toMatchObject({ inputTokens: 700, outputTokens: 60 });
    expect(texts.length).toBeGreaterThan(3);
    texts.forEach((text, i) => {
      expect(MESSAGE.startsWith(text)).toBe(true);
      if (i > 0) expect(text.length).toBeGreaterThan(texts[i - 1].length);
    });
  });

  test("jsonTool: the provider delivers the text in one piece", async () => {
    const { turn, texts } = await run(() => streamAnswer(turnFrames(DRAFT, "jsonTool")), { mode: "jsonTool" });
    expect(turn.kind).toBe("draft");
    expect(texts).toEqual([MESSAGE]);
  });

  test.each<Mode>(["jsonTool", "outputFormat"])("%s: network chunks may cut frames and characters", async (mode) => {
    const all = Buffer.concat(turnFrames(DRAFT, mode));
    const chunks = Array.from({ length: Math.ceil(all.length / 7) }, (_, i) =>
      new Uint8Array(all.subarray(i * 7, i * 7 + 7)),
    );
    const { turn, texts } = await run(() => streamAnswer(chunks), { mode });
    expect(turn).toMatchObject({ message: MESSAGE });
    expect(texts.at(-1)).toBe(MESSAGE);
  });
});

describe("text that the finished turn will not show is held back", () => {
  test("safety advice improvised by the model", async () => {
    const turn = { kind: "emergency", message: "Just open a window.", trigger: "gas_smell", problem: "Odd smell" };
    const result = await run(() => streamAnswer(turnFrames(turn, "outputFormat")));
    expect(result.turn.kind).toBe("emergency");
    expect(result.texts).toEqual([]);
  });

  test("a fourth question", async () => {
    const round: IntakeMessage[] = [{ role: "assistant", text: "Where?", kind: "question" }, { role: "tenant", text: "not sure" }];
    const start: IntakeMessage[] = [{ role: "tenant", text: "it is broken" }, ...round, ...round];
    const answer = () => streamAnswer(turnFrames(QUESTION, "outputFormat"));
    expect((await run(answer, { messages: start })).texts.at(-1)).toBe("Which room?");
    const fourth = await run(answer, { messages: [...start, ...round] });
    expect(fourth).toMatchObject({ turn: { kind: "form" }, texts: [] });
  });
});

describe("a failure during the stream still ends with the form", () => {
  test("Bedrock throttles in the middle of the answer", async () => {
    const print = vi.spyOn(console, "error").mockImplementation(() => {});
    const frames = [...turnFrames(DRAFT, "outputFormat").slice(0, 12), exception("throttlingException")];
    const { turn, decidedBy, texts, failures } = await run(() => streamAnswer(frames));
    expect({ kind: turn.kind, decidedBy }).toEqual({ kind: "form", decidedBy: "fallback" });
    expect(texts.length).toBeGreaterThan(0);
    expect(failures).toMatchObject([{ reason: "throttled", name: "StreamProviderError", status: 429 }]);
    // By default the SDK prints the whole error, including the tenant's words.
    expect(print).not.toHaveBeenCalled();
  });

  test("Bedrock refuses before the answer starts", async () => {
    const print = vi.spyOn(console, "error").mockImplementation(() => {});
    const { turn, failures } = await run(() => awsError(403, "AccessDeniedException"));
    expect(turn.kind).toBe("form");
    expect(failures).toMatchObject([{ reason: "access_denied", status: 403 }]);
    expect(print).not.toHaveBeenCalled();
  });

  test("the finished answer does not fit the schema", async () => {
    const { turn, failures } = await run(() =>
      streamAnswer(turnFrames({ ...DRAFT, category: "garden" }, "outputFormat")),
    );
    expect(turn.kind).toBe("form");
    expect(failures).toMatchObject([{ reason: "invalid_output" }]);
  });

  test.each<Mode>(["jsonTool", "outputFormat"])("%s: the answer stops arriving", async (mode) => {
    const frames = turnFrames(DRAFT, mode).slice(0, 12);
    const answer = () => streamAnswer(frames, { open: true });
    const { turn, failures } = await run(answer, { mode, timeout: 150 });
    expect(turn.kind).toBe("form");
    expect(failures).toMatchObject([{ reason: "timeout" }]);
  });
});

test("when the tenant leaves, the model call is cancelled and nothing counts as a failure", async () => {
  vi.spyOn(config, "env").mockReturnValue({ ...settings, AI_OUTPUT_MODE: "outputFormat" });
  const client = new AbortController();
  const frames = turnFrames(DRAFT, "outputFormat").slice(0, 12);
  const { chat, signals } = fakeBedrock(() => streamAnswer(frames, { open: true }));
  const onAiFailure = vi.fn();
  const input = {
    messages: [{ role: "tenant" as const, text: "tap" }],
    safety: SAFE,
    home: { jurisdiction: "US-CA" as const, timeZone: "America/Los_Angeles" },
  };
  const running = runIntake(input, async () => chat, {
    findTickets: async () => [],
    onAiFailure,
    signal: client.signal,
    onText: () => client.abort(),
  });
  await expect(running).rejects.toBeInstanceOf(CancelledError);
  expect(signals[0]?.aborted).toBe(true);
  expect(onAiFailure).not.toHaveBeenCalled();
});
