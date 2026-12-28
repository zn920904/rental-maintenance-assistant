import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { IntakeResult } from "@/ai/intake";
import { NotFoundError, RequestIdReusedError, TurnSupersededError } from "@/domain/errors";
import type { SafetyAnswers } from "@/domain/triage";
import { db, type Tx } from "./client";
import { getHome } from "./homes";
import { conversationMessages as messages, conversations, properties, units } from "./schema";

export type StoredMessage = typeof messages.$inferSelect;

export async function createConversation(input: { unitId: string; userId: string; safety: SafetyAnswers }) {
  const { jurisdiction, timeZone } = await getHome(input.unitId); // 404 for an unknown unit
  const [created] = await db().insert(conversations).values(input).returning({ id: conversations.id });
  return { ...created, home: { jurisdiction, timeZone } };
}

export async function getConversation(id: string) {
  const [row] = await db()
    .select({
      id: conversations.id,
      unitId: conversations.unitId,
      status: conversations.status,
      safety: conversations.safety,
      home: { jurisdiction: properties.jurisdiction, timeZone: properties.timeZone },
    })
    .from(conversations)
    .innerJoin(units, eq(units.id, conversations.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(eq(conversations.id, id));
  if (!row) throw new NotFoundError("conversation");
  return row;
}

// In the order in which they were stored. Timestamps are taken when a transaction starts,
// so two overlapping ones can finish the other way round.
export const loadMessages = (conversationId: string) =>
  db()
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.seq));

// The right to answer, for one request at a time. It is one short update and not an open
// transaction, because a model call takes seconds. It expires in case the server dies.
// `force` takes it away from a running request.
export async function takeLease(conversationId: string, ms: number, { force = false } = {}) {
  const lease = randomUUID();
  const free = or(isNull(conversations.leaseUntil), lt(conversations.leaseUntil, sql`now()`));
  const taken = await db()
    .update(conversations)
    .set({ leaseId: lease, leaseUntil: sql`now() + make_interval(secs => ${ms / 1000})` })
    .where(and(eq(conversations.id, conversationId), force ? undefined : free))
    .returning({ id: conversations.id });
  return taken.length > 0 ? lease : null;
}

// Only the owner can give it back. A slow request must not free the lease of the next one.
export async function releaseLease(conversationId: string, lease: string) {
  await db()
    .update(conversations)
    .set({ leaseId: null, leaseUntil: null })
    .where(and(eq(conversations.id, conversationId), eq(conversations.leaseId, lease)));
}

// Stores a tenant's message once, however often it is sent.
export async function addTenantMessage(conversationId: string, clientMessageId: string, text: string) {
  return db().transaction(async (tx) => {
    await lockConversation(tx, conversationId);
    await tx
      .insert(messages)
      .values({ conversationId, clientMessageId, role: "tenant", text })
      .onConflictDoNothing();
    const [message] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.clientMessageId, clientMessageId)));
    if (message.text !== text) throw new RequestIdReusedError();
    return message;
  });
}

type Answer = { question: StoredMessage; result: IntakeResult; text: string };

// Stores the answer to one message, or returns the one that is already there. With a lease, the
// answer is refused if the lease was lost or a newer message arrived in the meantime.
export async function saveAnswer({ question, result, text }: Answer, lease: string | null) {
  const { conversationId } = question;
  return db().transaction(async (tx) => {
    const conversation = await lockConversation(tx, conversationId);
    const [earlier] = await tx.select().from(messages).where(eq(messages.replyTo, question.id));
    if (earlier) return { message: earlier, created: false };

    if (lease) {
      const [newer] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conversationId),
            eq(messages.role, "tenant"),
            gt(messages.seq, question.seq),
          ),
        )
        .limit(1);
      if (conversation.leaseId !== lease || newer) throw new TurnSupersededError();
    }
    const { turn, decidedBy, modelId, promptVersion } = result;
    const [message] = await tx
      .insert(messages)
      .values({
        conversationId,
        role: "assistant",
        text,
        turn,
        decidedBy,
        modelId,
        promptVersion,
        replyTo: question.id,
      })
      .returning();
    return { message, created: true };
  });
}

// Messages of one conversation are written one after another, so their numbers follow the order.
async function lockConversation(tx: Tx, id: string) {
  const [row] = await tx
    .select({ leaseId: conversations.leaseId })
    .from(conversations)
    .where(eq(conversations.id, id))
    .for("update");
  if (!row) throw new NotFoundError("conversation");
  return row;
}
