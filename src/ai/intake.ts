import "server-only";
import { CancelledError } from "@/domain/errors";
import { safetyInstructions, triage, type SafetyAnswers } from "@/domain/triage";
import { MAX_DESCRIPTION, type Category, type Jurisdiction, type Trigger } from "@/domain/types";
import { ask, type Usage } from "./ask";
import { AiCallError, toAiCallError } from "./errors";
import type { ChatModel } from "./model";
import { ModelOutput } from "./output";
import { PROMPTS } from "./prompts/compose";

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

export type IntakeResult = {
  turn: IntakeTurn;
  decidedBy: "rules" | "model" | "fallback";
  modelId: string | null;
  // The instructions behind the answer; null if the model did not decide.
  promptVersion: string | null;
  usage: Usage | null;
};

const HISTORY_LIMIT = 30;
const MAX_QUESTIONS = 3;

type Options = {
  onAiFailure: (err: AiCallError) => void;
  // Receives the assistant's message while it is being written.
  onText?: (message: string) => void;
  signal?: AbortSignal;
  now?: Date;
};

// Decides the next step of a repair request. It stores nothing.
export async function runIntake(
  input: IntakeInput,
  getChat: () => Promise<ChatModel>,
  { onAiFailure, onText, signal, now = new Date() }: Options,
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
      promptVersion: null,
      usage: null,
    };
  }

  const form: IntakeTurn = { kind: "form", report: { category: null, description, safety } };
  const mayAsk = messages.filter((m) => m.role === "assistant").length < MAX_QUESTIONS;
  const onPartial = onText && previewOf(mayAsk ? ["question", "draft"] : ["draft"], onText);
  let answer: Awaited<ReturnType<typeof askModel>>;
  try {
    answer = await askModel(messages, await getChat(), { signal, onPartial });
  } catch (err) {
    if (signal?.aborted) throw new CancelledError();
    const failure = toAiCallError(err);
    if (!(failure instanceof AiCallError)) throw failure;
    // A repair request must not depend on a model being available.
    onAiFailure(failure);
    return { turn: form, decidedBy: "fallback", modelId: null, promptVersion: null, usage: null };
  }

  const { turn, modelId, usage } = answer;
  const promptVersion = PROMPTS.tenant_intake.version;
  const byModel = (next: IntakeTurn): IntakeResult => ({
    turn: next,
    decidedBy: "model",
    modelId,
    promptVersion,
    usage,
  });
  switch (turn.kind) {
    case "question":
      if (mayAsk) return byModel(turn);
      return { turn: form, decidedBy: "fallback", modelId, promptVersion, usage };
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

// Passes on the message only when the finished turn will show it as well. The kind comes first
// in the answer. Text of an emergency is held back: tenants see reviewed safety advice only.
function previewOf(kinds: string[], onText: (message: string) => void) {
  let last = "";
  return (partial: unknown) => {
    const { kind, message } = (partial as { turn?: { kind?: string; message?: unknown } }).turn ?? {};
    if (!kind || !kinds.includes(kind) || typeof message !== "string" || message === last) return;
    last = message;
    onText(message);
  };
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
  chat: ChatModel,
  options: { signal?: AbortSignal; onPartial?: (partial: unknown) => void },
) {
  const recent = messages.slice(-HISTORY_LIMIT);
  // Bedrock rejects a conversation that starts with the assistant, such as our own greeting.
  const conversation = recent.slice(recent.findIndex((m) => m.role === "tenant"));
  const { output, usage } = await ask(chat, {
    prompt: PROMPTS.tenant_intake,
    messages: conversation.map(({ role, text }) => ({
      role: role === "tenant" ? ("user" as const) : ("assistant" as const),
      content: text,
    })),
    schema: ModelOutput,
    maxOutputTokens: 500,
    ...options,
  });
  return { turn: output.turn, modelId: chat.modelId, usage };
}
