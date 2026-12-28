import "server-only";
import type { ToolSet } from "ai";
import { CancelledError } from "@/domain/errors";
import { emergencyOf, safetyInstructions, triage, type SafetyAnswers } from "@/domain/triage";
import { groundRoom, roomFromWords, type Room, type RoomMatch } from "@/domain/rooms";
import { MAX_DESCRIPTION, type Category, type Jurisdiction, type Trigger } from "@/domain/types";
import { ask, type Preview, type Usage } from "./ask";
import { AiCallError, toAiCallError } from "./errors";
import { completeWords, guardText, type Finding } from "./guard";
import type { ChatModel } from "./model";
import { ModelOutput } from "./output";
import { PROMPTS } from "./prompts/compose";
import { intakeTools, type FindTickets, type RelatedTicket } from "./tools";
import { tenantBlocks } from "./untrusted";

export type IntakeMessage = {
  role: "tenant" | "assistant";
  text: string;
  // What an earlier answer was
  kind?: IntakeTurn["kind"];
};

export type IntakeInput = {
  messages: IntakeMessage[];
  safety: SafetyAnswers;
  home: { jurisdiction: Jurisdiction; timeZone: string };
};

// The fields to send to POST /api/reports. `null` means the tenant still has to choose.
type ReportFields = {
  category: Category | null;
  room: Room | null;
  description: string;
  safety: SafetyAnswers;
};

export type IntakeTurn =
  | { kind: "question"; message: string; quickReplies: string[] }
  | {
      kind: "draft";
      message: string;
      problem: string;
      // How the model's room was read. Many "unknown" results mean the prompt does not work.
      roomMatch: RoomMatch;
      // A suggestion. The tenant decides whether it is the same problem ("sameAs" of the report).
      relatedTicket: RelatedTicket | null;
      report: ReportFields;
    }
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
  steps: number;
  toolsUsed: string[];
};

const WITHOUT_MODEL = { modelId: null, promptVersion: null, usage: null, steps: 0, toolsUsed: [] };

const HISTORY_LIMIT = 30;
const MAX_QUESTIONS = 3;
// Every message is a paid call, so an endless conversation ends with the form.
const MAX_TENANT_MESSAGES = 30;

type Options = {
  findTickets: FindTickets;
  onAiFailure: (err: AiCallError) => void;
  // What had to be taken out of the model's answer. A sign that somebody fooled it.
  onGuard?: (findings: Finding[]) => void;
  // Receives the assistant's message while it is being written.
  onText?: (message: string) => void;
  // Takes back the text sent so far.
  onReset?: () => void;
  signal?: AbortSignal;
  now?: Date;
};

const tenantWords = (messages: IntakeMessage[]) =>
  messages.filter((m) => m.role === "tenant").map((m) => m.text).join("\n");

// The rules alone, over everything the tenant wrote.
export function isEmergency({ messages, safety, home }: IntakeInput, now = new Date()) {
  return emergencyOf({ description: tenantWords(messages), safety, ...home, now }) !== null;
}

// An answer as the tenant read it. The model gets this text in later turns.
export function spokenText(turn: IntakeTurn): string {
  switch (turn.kind) {
    case "question":
      return [turn.message, ...turn.quickReplies.map((reply) => `- ${reply}`)].join("\n");
    case "draft": {
      const { category, room } = turn.report;
      return `${turn.message}\n${turn.problem} (${[category, room].filter(Boolean).join(", ")})`;
    }
    case "emergency":
      return turn.safetyInstructions.join("\n");
    case "form":
      return "Please fill in the form.";
  }
}

// Decides the next step of a repair request. It stores nothing.
export async function runIntake(
  input: IntakeInput,
  getChat: () => Promise<ChatModel>,
  { findTickets, onAiFailure, onGuard, onText, onReset, signal, now = new Date() }: Options,
): Promise<IntakeResult> {
  const { messages, safety, home } = input;
  // The tenant's own words become the record, not the model's summary of them.
  const words = tenantWords(messages);
  const description = words.slice(0, MAX_DESCRIPTION).toWellFormed().trimEnd();
  const roomInWords = roomFromWords(words);
  const triageWith = (answers: SafetyAnswers) =>
    triage({ category: "other", description: words, safety: answers, ...home, now });

  // Rules first, over everything the tenant wrote, before the history is shortened.
  const ruled = triageWith(safety);
  if (ruled.severity === "emergency") {
    return { turn: emergency(ruled, roomInWords, description, safety), decidedBy: "rules", ...WITHOUT_MODEL };
  }

  const form: IntakeTurn = { kind: "form", report: { category: null, room: roomInWords, description, safety } };
  if (messages.filter((m) => m.role === "tenant").length > MAX_TENANT_MESSAGES) {
    return { turn: form, decidedBy: "fallback", ...WITHOUT_MODEL };
  }
  const mayAsk = messages.filter((m) => m.kind === "question").length < MAX_QUESTIONS;
  const preview = onText && previewOf(mayAsk ? ["question", "draft"] : ["draft"], onText, onReset);
  const { tools, ticketFor } = intakeTools(findTickets, now);
  let answer: Awaited<ReturnType<typeof askModel>>;
  try {
    answer = await askModel(messages, await getChat(), { tools, signal, preview });
  } catch (err) {
    if (signal?.aborted) throw new CancelledError();
    const failure = toAiCallError(err);
    if (!(failure instanceof AiCallError)) throw failure;
    // A repair request must not depend on a model being available.
    onAiFailure(failure);
    return { turn: form, decidedBy: "fallback", ...WITHOUT_MODEL };
  }

  const { turn, ...details } = answer;
  const byModel = (next: IntakeTurn): IntakeResult => {
    const { turn: guarded, findings } = guardTurn(next);
    if (findings.length > 0) onGuard?.(findings);
    return { turn: guarded, decidedBy: "model", ...details };
  };
  switch (turn.kind) {
    case "question":
      if (mayAsk) return byModel(turn);
      return { turn: form, decidedBy: "fallback", ...details };
    case "draft": {
      const { message, problem, category } = turn;
      const { room, match: roomMatch } = groundRoom(turn.room, words);
      return byModel({
        kind: "draft",
        message,
        problem,
        roomMatch,
        // Only a ticket that was found in this request counts, whatever the model writes here.
        relatedTicket: ticketFor(turn.relatedTicket),
        report: { category, room, description, safety },
      });
    }
    case "emergency": {
      // The model names the danger. The rules decide what it means, for example no heat in July.
      const answers = { ...safety, [turn.trigger]: true };
      const result = triageWith(answers);
      if (result.severity === "emergency") return byModel(emergency(result, roomInWords, description, answers));
      return byModel({
        kind: "draft",
        message: turn.message,
        problem: turn.problem,
        roomMatch: "none",
        relatedTicket: null,
        report: { category: result.category, room: roomInWords, description, safety: answers },
      });
    }
  }
}

// The words of the model that a tenant will read. An emergency has none: its advice is reviewed text,
// so nothing that is found here can hide it.
function guardTurn(turn: IntakeTurn): { turn: IntakeTurn; findings: Finding[] } {
  if (turn.kind !== "question" && turn.kind !== "draft") return { turn, findings: [] };
  const message = guardText(turn.message);
  if (turn.kind === "question") {
    const replies = turn.quickReplies.map((reply) => guardText(reply));
    return {
      turn: {
        ...turn,
        message: message.text ?? "Please describe what is not working, and in which room.",
        quickReplies: turn.quickReplies.filter((_, i) => replies[i].findings.length === 0),
      },
      findings: [...new Set([message, ...replies].flatMap((part) => part.findings))],
    };
  }
  const problem = guardText(turn.problem, { strict: false });
  return {
    turn: {
      ...turn,
      message: message.text ?? "Please check this report before you send it.",
      problem: problem.text ?? turn.report.description.slice(0, 300),
    },
    findings: [...new Set([...message.findings, ...problem.findings])],
  };
}

// Passes on the message only when the finished turn will show it as well. The kind comes first
// in the answer. Text of an emergency is held back: tenants see reviewed safety advice only.
// Everything is guarded before it is shown, so only complete words are.
function previewOf(
  kinds: string[],
  onText: (message: string) => void,
  onReset?: () => void,
): Preview {
  let last = "";
  return {
    onPartial(partial) {
      const { turn } = (partial ?? {}) as { turn?: { kind?: string; message?: unknown } };
      const { kind, message } = turn ?? {};
      if (!kind || !kinds.includes(kind) || typeof message !== "string") return;
      // The next field has begun, so this one is finished.
      const finished = Object.keys(turn!).length > 2;
      const words = finished ? message : completeWords(message);
      const { text, findings } = words ? guardText(words) : { text: "", findings: [] };
      if (text === null && findings.length > 0) {
        // Every longer text contains it too, so nothing more of this step appears.
        if (last) onReset?.();
        last = "";
        return;
      }
      if (!text || text === last) return;
      last = text;
      onText(text);
    },
    onDiscard() {
      if (last) onReset?.();
      last = "";
    },
  };
}

function emergency(
  { category, triggers }: { category: Category; triggers: Trigger[] },
  room: Room | null,
  description: string,
  answers: SafetyAnswers,
): IntakeTurn {
  // Carried in the answers, so the report is an emergency even if the text is shortened.
  const safety = { ...answers, ...Object.fromEntries(triggers.map((t) => [t, true])) };
  return {
    kind: "emergency",
    safetyInstructions: safetyInstructions(triggers),
    report: { category, room, description, safety },
  };
}

async function askModel(
  messages: IntakeMessage[],
  chat: ChatModel,
  options: { tools: ToolSet; signal?: AbortSignal; preview?: Preview },
) {
  const recent = messages.slice(-HISTORY_LIMIT);
  // Bedrock rejects a conversation that starts with the assistant, such as our own greeting.
  const conversation = recent.slice(recent.findIndex((m) => m.role === "tenant"));
  const block = tenantBlocks();
  const { output, ...details } = await ask(chat, {
    prompt: PROMPTS.tenant_intake,
    messages: conversation.map(({ role, text }) => ({
      role: role === "tenant" ? ("user" as const) : ("assistant" as const),
      content: role === "tenant" ? block(text) : text,
    })),
    schema: ModelOutput,
    maxOutputTokens: 500,
    ...options,
  });
  const promptVersion = PROMPTS.tenant_intake.version;
  return { turn: output.turn, modelId: chat.modelId, promptVersion, ...details };
}
