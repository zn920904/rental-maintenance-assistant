import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { Category } from "@/domain/types";
import type { BriefOutput, ModelTurn } from "./output";

export const MOCK_MODEL_ID = "mock";

type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];

// Stands in for the model during development. Every message starts with [mock].
export function createMockModel() {
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: MOCK_MODEL_ID,
    doGenerate: async (options) => {
      const { text, ...end } = answer(options);
      return { content: [{ type: "text", text }], ...end, warnings: [] };
    },
    doStream: async (options) => {
      const { text, ...end } = answer(options);
      const pieces = text.match(/[^]{1,12}/g) ?? [];
      return {
        stream: simulateReadableStream({
          chunkDelayInMs: 40,
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "1" },
            ...pieces.map((delta) => ({ type: "text-delta" as const, id: "1", delta })),
            { type: "text-end", id: "1" },
            { type: "finish", ...end },
          ],
        }),
      };
    },
  });
}

function answer(options: CallOptions) {
  const words = userText(options);
  const text = JSON.stringify(wantsBrief(options) ? scriptedBrief(words) : { turn: scriptedTurn(words) });
  const inputTokens = Math.ceil(JSON.stringify(options.prompt).length / 4);
  const outputTokens = Math.ceil(text.length / 4);
  return {
    text,
    finishReason: { unified: "stop" as const, raw: "end_turn" },
    usage: {
      inputTokens: { total: inputTokens, noCache: inputTokens, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: outputTokens, text: outputTokens, reasoning: 0 },
    },
  };
}

const CATEGORY_WORDS: [Category, RegExp][] = [
  ["plumbing", /tap|faucet|sink|toilet|drain|leak|shower/i],
  ["electrical", /outlet|light|switch|breaker/i],
  ["appliance", /fridge|oven|stove|dishwasher|washer|dryer/i],
  ["heating", /heat|radiator|thermostat/i],
];

function scriptedTurn(text: string): ModelTurn {
  // A danger the keyword rules do not know, to try the model's own emergency turn.
  if (/melting/i.test(text)) {
    return {
      kind: "emergency",
      message: "[mock] This could be dangerous.",
      trigger: "fire_or_electrical",
      problem: "Something is melting",
    };
  }
  const category = CATEGORY_WORDS.find(([, words]) => words.test(text))?.[0];
  if (!category) {
    return {
      kind: "question",
      message: "[mock] What is not working?",
      quickReplies: ["A tap or drain", "An outlet or light", "An appliance"],
    };
  }
  return {
    kind: "draft",
    message: "[mock] I have prepared a report for the repair team. Is everything right?",
    category,
    location: /kitchen|bathroom|bedroom/i.exec(text)?.[0].toLowerCase() ?? null,
    problem: text.slice(0, 200),
  };
}

// The schema that comes with the call tells the two tasks apart.
const wantsBrief = ({ responseFormat }: CallOptions) =>
  responseFormat?.type === "json" && "headline" in (responseFormat.schema?.properties ?? {});

function scriptedBrief(facts: string): BriefOutput {
  const { category, reports } = JSON.parse(facts) as { category: string; reports: { text: string }[] };
  return {
    headline: `[mock] ${category} problem, reported ${reports.length} time(s)`,
    summary: `[mock] ${reports.map((r) => r.text).join(" / ")}`.slice(0, 800),
    openQuestions: [],
  };
}

const userText = ({ prompt }: CallOptions) =>
  prompt
    .flatMap((m) => (m.role === "user" ? m.content : []))
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ");
