import "server-only";
import { and, asc, count, desc, eq, max, sql } from "drizzle-orm";
import type { User } from "@/auth/identity";
import { NotShareableError } from "@/domain/errors";
import { readableBy, SCOPES, writtenBy } from "./access";
import { db } from "./client";
import { accessLog, conversations, conversationShares, properties, reports, tickets, units } from "./schema";

// Long enough for a weekend. The author can end it at any time, or start it again.
export const SHARE_DAYS = 3;

export async function shareConversation(conversationId: string) {
  const [open] = await db()
    .select({ id: tickets.id })
    .from(reports)
    .innerJoin(tickets, eq(tickets.id, reports.ticketId))
    .where(and(eq(reports.conversationId, conversationId), eq(tickets.status, "open")));
  if (!open) throw new NotShareableError();
  const expiresAt = sql`now() + make_interval(days => ${SHARE_DAYS})`;
  const [share] = await db()
    .insert(conversationShares)
    .values({ conversationId, expiresAt })
    .onConflictDoUpdate({ target: conversationShares.conversationId, set: { expiresAt } })
    .returning({ sharedUntil: conversationShares.expiresAt });
  return share;
}

export const stopSharing = (conversationId: string) =>
  db().delete(conversationShares).where(eq(conversationShares.conversationId, conversationId));

// The conversations behind a ticket that this user may read. Those of roommates are not mentioned.
export async function conversationsOf(user: User, ticketId: string) {
  const mine = user.role === "tenant";
  if (!mine && user.role !== "manager") return [];
  const rows = await db()
    .selectDistinct({
      id: conversations.id,
      startedAt: conversations.createdAt,
      sharedUntil: sql<Date | null>`case when ${conversationShares.expiresAt} > now() then ${conversationShares.expiresAt} end`.mapWith(
        conversationShares.expiresAt,
      ),
    })
    .from(conversations)
    .innerJoin(reports, eq(reports.conversationId, conversations.id))
    .leftJoin(conversationShares, eq(conversationShares.conversationId, conversations.id))
    .where(and(eq(reports.ticketId, ticketId), mine ? writtenBy(user) : readableBy(user)))
    .orderBy(asc(conversations.createdAt));
  return rows.map((row) => ({ ...row, mine }));
}

// How often others read a conversation. For its author, who sees no names.
export async function readsOf(conversationId: string) {
  const [reads] = await db()
    .select({ times: count(), last: max(accessLog.occurredAt) })
    .from(accessLog)
    .where(eq(accessLog.conversationId, conversationId));
  return reads;
}

// The way back to a ticket, for tenants and managers. The most urgent ones come first.
export async function openTicketsFor(user: User) {
  if (user.role !== "tenant" && user.role !== "manager") return [];
  return db()
    .select({
      id: tickets.id,
      category: tickets.category,
      severity: tickets.severity,
      openedAt: tickets.openedAt,
      name: properties.name,
      unit: units.label,
      timeZone: properties.timeZone,
    })
    .from(tickets)
    .innerJoin(units, eq(units.id, tickets.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(and(eq(tickets.status, "open"), SCOPES[user.role](user)))
    .orderBy(desc(tickets.severity), asc(tickets.openedAt), asc(tickets.id))
    .limit(50);
}
