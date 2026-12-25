import "server-only";
import { generateText, Output } from "ai";
import { env } from "@/config/env";
import { safetyInstructions, triage, type SafetyAnswers } from "@/domain/triage";
import { MAX_DESCRIPTION, type Category, type Jurisdiction, type Trigger } from "@/domain/types";
import { AiCallError, toAiCallError } from "./errors";
import type { ChatModel } from "./model";
import { ModelOutput, type ModelTurn } from "./turn";

export type IntakeMessage = { role: "tenant" | "assistant"; text: string };

export type IntakeInput = {
  messages: IntakeMessage[];
  safety: SafetyAnswers;
  home: { jurisdiction: Jurisdiction; timeZone: string };
};

// The fields to send to POST /api/reports. `null` means the tenant still has to choose.
type ReportFields = { category: Category | null; description: string; safety: SafetyAnswers };

export type IntakeTurn =
  | { kind: "question"; message: string; quickReplies: string[] }
  | { kind: "draft"; message: string; location: string | null; problem: string; report: ReportFields }
  | { kind: "emergency"; safetyInstructions: string[]; report: ReportFields }
  // The plain form, for when the assistant cannot help.
  | { kind: "form"; report: ReportFields };

type Usage = { inputTokens?: number; outputTokens?: number };
export type IntakeResult = {
  turn: IntakeTurn;
  decidedBy: "rules" | "model" | "fallback";
  modelId: string | null;
  usage: Usage | null;
};

const HISTORY_LIMIT = 30;
const MAX_QUESTIONS = 3;

const INSTRUCTIONS = `You take repair requests from tenants of rental homes. Choose exactly one kind of turn:
- emergency: the tenant describes gas or carbon monoxide, fire, smoke, a burning smell, sparks, an electric shock, flooding, no heat, or an entry door that does not lock. If in doubt, choose this.
- question: one fact is missing that a repair person needs, such as the room or what exactly fails. Ask one question at a time.
- draft: the problem is clear enough to send someone.
Answer in the language the tenant writes in. Do not promise a time, a cost or who pays, and do not give repair instructions.`;

// Decides the next step of a repair request. It stores nothing.
export async function runIntake(
  input: IntakeInput,
  getChat: () => Promise<ChatModel>,
  onAiFailure: (err: AiCallError) => void,
  now = new Date(),
): Promise<IntakeResult> {
  const { messages, safety, home } = input;
  // The tenant's own words become the record, not the model's summary of them.
  const words = messages.filter((m) => m.role === "tenant").map((m) => m.text).join("\n");
  const description = words.slice(0, MAX_DESCRIPTION).toWellFormed().trimEnd();
  const triageWith = (answers: SafetyAnswers) =>
    triage({ category: "other", description: words, safety: answers, ...home, now });

  // Rules first, over everything the tenant wrote, before the history is shortened.
  const ruled = triageWith(safety);
  if (ruled.severity === "emergency") {
    return {
      turn: emergency(ruled, description, safety),
      decidedBy: "rules",
      modelId: null,
      usage: null,
    };
  }

  const form: IntakeTurn = { kind: "form", report: { category: null, description, safety } };
  let answer: Awaited<ReturnType<typeof askModel>>;
  try {
    answer = await askModel(messages, await getChat());
  } catch (err) {
    const failure = toAiCallError(err);
    if (!(failure instanceof AiCallError)) throw failure;
    // A repair request must not depend on a model being available.
    onAiFailure(failure);
    return { turn: form, decidedBy: "fallback", modelId: null, usage: null };
  }

  const { turn, modelId, usage } = answer;
  const byModel = (next: IntakeTurn): IntakeResult => ({ turn: next, decidedBy: "model", modelId, usage });
  switch (turn.kind) {
    case "question": {
      const asked = messages.filter((m) => m.role === "assistant").length;
      if (asked >= MAX_QUESTIONS) return { turn: form, decidedBy: "fallback", modelId, usage };
      return byModel(turn);
    }
    case "draft": {
      const { message, location, problem, category } = turn;
      return byModel({ kind: "draft", message, location, problem, report: { category, description, safety } });
    }
    case "emergency": {
      // The model names the danger. The rules decide what it means, for example no heat in July.
      const answers = { ...safety, [turn.trigger]: true };
      const result = triageWith(answers);
      if (result.severity === "emergency") return byModel(emergency(result, description, answers));
      return byModel({
        kind: "draft",
        message: turn.message,
        location: null,
        problem: turn.problem,
        report: { category: result.category, description, safety: answers },
      });
    }
  }
}

function emergency(
  { category, triggers }: { category: Category; triggers: Trigger[] },
  description: string,
  answers: SafetyAnswers,
): IntakeTurn {
  // Carried in the answers, so the report is an emergency even if the text is shortened.
  const safety = { ...answers, ...Object.fromEntries(triggers.map((t) => [t, true])) };
  return {
    kind: "emergency",
    safetyInstructions: safetyInstructions(triggers),
    report: { category, description, safety },
  };
}

async function askModel(
  messages: IntakeMessage[],
  { model, modelId, ensureCredentials }: ChatModel,
): Promise<{ turn: ModelTurn; modelId: string; usage: Usage }> {
  await ensureCredentials();
  const recent = messages.slice(-HISTORY_LIMIT);
  // Bedrock rejects a conversation that starts with the assistant, such as our own greeting.
  const conversation = recent.slice(recent.findIndex((m) => m.role === "tenant"));
  const result = await generateText({
    model,
    instructions: INSTRUCTIONS,
    messages: conversation.map(({ role, text }) => ({
      role: role === "tenant" ? ("user" as const) : ("assistant" as const),
      content: text,
    })),
    output: Output.object({ schema: ModelOutput }),
    // Pinned: "auto" can change the mode when the model id changes.
    providerOptions: { amazonBedrock: { structuredOutputMode: "jsonTool" } },
    maxOutputTokens: 500,
    maxRetries: 1,
    timeout: env().AI_TIMEOUT_MS,
  });
  const { inputTokens, outputTokens } = result.usage;
  return { turn: result.output.turn, modelId, usage: { inputTokens, outputTokens } };
}
