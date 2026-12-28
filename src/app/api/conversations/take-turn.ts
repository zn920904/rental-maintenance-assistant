import type { AiCallError } from "@/ai/errors";
import { isEmergency, runIntake, spokenText, type IntakeMessage, type IntakeResult } from "@/ai/intake";
import { getChatModel } from "@/ai/model";
import type { FindTickets } from "@/ai/tools";
import { noteSuspicions } from "@/ai/untrusted";
import { env } from "@/config/env";
import {
  addTenantMessage,
  getConversation,
  loadMessages,
  releaseLease,
  saveAnswer,
  takeLease,
  type StoredMessage,
} from "@/db/conversations";
import { relatedTickets } from "@/db/tickets";
import {
  ConversationClosedError,
  RequestIdReusedError,
  TurnRunningError,
  TurnSupersededError,
} from "@/domain/errors";
import { NO_DANGER } from "@/domain/triage";
import { describeForLog } from "@/http/handler";

type NewMessage = { clientMessageId: string; text: string };
type Live = { signal: AbortSignal; onText?: (message: string) => void; onReset?: () => void };

// Does everything that can still fail with an ordinary status code, then returns the function
// that answers. That function must be called, because it gives the lease back.
export async function startTurn(conversationId: string, sent: NewMessage, requestId: string) {
  const conversation = await getConversation(conversationId);
  const { safety, home, unitId } = conversation;
  const before = await loadMessages(conversationId);

  // A retry gets the stored answer: no second model call and no second bill.
  const known = before.find((m) => m.clientMessageId === sent.clientMessageId);
  if (known && known.text !== sent.text) throw new RequestIdReusedError();
  const stored = known && replyTo(known, before);
  if (stored) return async () => replay(stored);

  const message: IntakeMessage = { role: "tenant", text: sent.text };
  const urgent = isEmergency({ messages: [...before.map(fromStored), message], safety, home });
  const newDanger = () => isEmergency({ messages: [message], safety: NO_DANGER, home });
  if (conversation.status !== "open" && !newDanger()) throw new ConversationClosedError();

  // One answer at a time, so two tabs cannot mix two conversations. An emergency does not wait:
  // it takes the lease away, and the answer that is still running will be refused.
  // The lease comes first: a request that is turned away must leave nothing behind.
  const lease = await takeLease(conversationId, env().AI_TIMEOUT_MS + 10_000, { force: urgent });
  if (!lease) throw new TurnRunningError();
  try {
    const question = await addTenantMessage(conversationId, sent.clientMessageId, sent.text);
    noteSuspicions(requestId, sent.text);
    return (live: Live) => answer(question, live).finally(() => releaseLease(conversationId, lease));
  } catch (err) {
    await releaseLease(conversationId, lease);
    throw err;
  }

  async function answer(question: StoredMessage, live: Live) {
    // Look again: another request with the same id may have been answered while this one waited.
    const history = await loadMessages(conversationId);
    const answered = replyTo(question, history);
    if (answered) return replay(answered);
    // An answer to an older message would stand behind a newer one.
    const newer = history.some((m) => m.role === "tenant" && m.seq > question.seq);
    if (newer && !urgent) throw new TurnSupersededError();

    const result = await runIntake({ messages: history.map(fromStored), safety, home }, getChatModel, {
      ...live,
      findTickets: searchFor(unitId, requestId),
      onAiFailure: (failure: AiCallError) =>
        console.warn(`[${requestId}] intake continues without the model:`, failure.toLog()),
      onGuard: (findings) => console.warn(`[${requestId}] guard: ${findings.join(", ")}`),
    });
    const text = spokenText(result.turn);
    const saved = await saveAnswer({ question, result, text }, urgent ? null : lease);
    if (!saved.created) return replay(saved.message);
    return { ...result, ...idsOf(saved.message), replayed: false };
  }
}

// The home comes from the conversation, never from the model. A failed search must not reach the
// model as an error, because database errors contain the query and its values.
const searchFor =
  (unitId: string, requestId: string): FindTickets =>
  async (category) => {
    try {
      return await relatedTickets(unitId, category);
    } catch (err) {
      console.error(`[${requestId}] ticket search failed:`, describeForLog(err));
      return null;
    }
  };

const replyTo = (question: StoredMessage, all: StoredMessage[]) =>
  all.find((m) => m.replyTo === question.id);

// The model gets what the tenant saw. Its own tool calls are not stored: one call without its
// result would break every later turn.
const fromStored = ({ role, text, turn }: StoredMessage): IntakeMessage => ({ role, text, kind: turn?.kind });

const idsOf = ({ conversationId, id, replyTo }: StoredMessage) => ({ conversationId, messageId: id, replyTo });

// What the call cost belongs to the first answer and is not repeated.
function replay(message: StoredMessage) {
  const { turn, decidedBy, modelId, promptVersion } = message as StoredMessage & Pick<IntakeResult, "turn" | "decidedBy">;
  return { turn, decidedBy, modelId, promptVersion, usage: null, steps: 0, toolsUsed: [], ...idsOf(message), replayed: true };
}
