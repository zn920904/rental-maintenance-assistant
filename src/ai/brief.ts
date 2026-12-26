import "server-only";
import { createHash } from "node:crypto";
import { redactPrivate } from "@/domain/redact";
import type { Room } from "@/domain/rooms";
import type { BriefAudience, Category, Severity, Trigger } from "@/domain/types";
import { ask } from "./ask";
import { AiCallError, toAiCallError } from "./errors";
import type { ChatModel } from "./model";
import { BriefOutput } from "./output";
import { PROMPTS } from "./prompts/compose";

type Ticket = {
  id: string;
  category: Category;
  severity: Severity;
  triggers: Trigger[];
  reports: { room: Room | null; description: string; reportedAt: Date }[];
};

export type StoredBrief = {
  key: string;
  ticketId: string;
  audience: BriefAudience;
  promptVersion: string;
  modelId: string;
  content: BriefOutput;
};
export type BriefStore = {
  find: (key: string) => Promise<BriefOutput | undefined>;
  save: (brief: StoredBrief) => Promise<void>;
};

const MAX_REPORTS = 20;

// What this audience may know, chosen field by field. The model never sees more than this,
// so no instruction and no clever message can make it reveal the rest.
export function factsFor(audience: BriefAudience, ticket: Ticket) {
  const { category, severity, triggers } = ticket;
  const clean = audience === "vendor" ? redactPrivate : (text: string) => text;
  // The first report and the newest ones
  const reports = ticket.reports.filter((_, i, all) => i === 0 || i > all.length - MAX_REPORTS);
  return {
    category,
    severity,
    triggers,
    reports: reports.map((r) => ({
      reportedAt: r.reportedAt.toISOString(),
      room: r.room,
      text: clean(r.description),
    })),
  };
}

// A summary for a manager or a vendor. Without the model, the facts alone are the answer.
export async function writeBrief(
  ticket: Ticket,
  audience: BriefAudience,
  getChat: () => Promise<ChatModel>,
  store: BriefStore,
  onAiFailure: (err: AiCallError) => void,
) {
  const prompt = PROMPTS[`${audience}_brief`];
  const facts = factsFor(audience, ticket);
  const known = { audience, facts, promptVersion: prompt.version };
  try {
    const chat = await getChat();
    // Same facts, prompt and model: the stored brief is still valid. Any change gives a new key.
    const question = JSON.stringify(facts);
    const key = createHash("sha256")
      .update(JSON.stringify([ticket.id, audience, prompt.version, chat.modelId, question]))
      .digest("hex");
    const stored = await store.find(key);
    if (stored) return { ...known, brief: stored, modelId: chat.modelId, reused: true };

    const { output } = await ask(chat, {
      prompt,
      messages: [{ role: "user", content: question }],
      schema: BriefOutput,
      maxOutputTokens: 700,
    });
    await store.save({
      key,
      ticketId: ticket.id,
      audience,
      promptVersion: prompt.version,
      modelId: chat.modelId,
      content: output,
    });
    return { ...known, brief: output, modelId: chat.modelId, reused: false };
  } catch (err) {
    const failure = toAiCallError(err);
    if (!(failure instanceof AiCallError)) throw failure;
    onAiFailure(failure);
    return { ...known, brief: null, modelId: null, reused: false };
  }
}
