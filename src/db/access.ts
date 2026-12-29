import "server-only";
import { and, eq, exists, gt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Role, User } from "@/auth/identity";
import { decide, type Action, type ConversationAction, type TicketAction, type Tie } from "@/auth/policy";
import { ForbiddenError, NotFoundError } from "@/domain/errors";
import { db } from "./client";
import { accessLog, conversations, conversationShares, dispatches, memberships, properties, reports, tickets, units, visits } from "./schema";

// How somebody is tied to a thing. The role comes from the identity provider, the homes, properties
// and companies come from this database and are looked up for every request, so moving out counts at
// once. What a tie allows is in src/auth/policy.ts.

const member = (user: User, where: SQL) =>
  exists(
    db()
      .select({ one: sql`1` })
      .from(memberships)
      .where(and(eq(memberships.userId, user.id), where)),
  );

export async function requireHome(user: User, unitId: string) {
  const livesHere = and(eq(units.id, unitId), member(user, eq(memberships.unitId, units.id)));
  const [home] = user.role === "tenant" ? await db().select({ id: units.id }).from(units).where(livesHere) : [];
  if (!home) throw new NotFoundError("unit");
}

// A conversation belongs to the person who wrote it, not to the home. Roommates have their own.
// A manager can read it only while the author allows it, and every time is written down.
export async function requireConversation(user: User, conversationId: string, action: ConversationAction) {
  const of = (tie: SQL | undefined) =>
    db()
      .select({ sharedUntil: conversationShares.expiresAt })
      .from(conversations)
      .leftJoin(conversationShares, eq(conversationShares.conversationId, conversations.id))
      .where(and(eq(conversations.id, conversationId), tie));
  if (user.role === "tenant") {
    const [own] = await of(writtenBy(user));
    return { tie: enforce(own ? "author" : null, action, "conversation"), sharedUntil: null };
  }
  const [shared] = user.role === "manager" ? await of(readableBy(user)) : [];
  enforce(shared ? "reader" : null, action, "conversation");
  // Before the first word is read. If this fails, nothing is shown.
  const sharedUntil = shared.sharedUntil!;
  await db().insert(accessLog).values({ userId: user.id, action, conversationId, sharedUntil });
  return { tie: "reader" as const, sharedUntil };
}

export const writtenBy = (user: User) =>
  and(eq(conversations.userId, user.id), member(user, eq(memberships.unitId, conversations.unitId)));

// Checked with every request, so it ends at once: with its time, when the author takes it back or
// moves out, when the ticket is closed, or when the manager loses the property.
const author = alias(memberships, "author");
export const readableBy = (user: User) =>
  and(
    gt(conversationShares.expiresAt, sql`now()`),
    exists(
      db()
        .select({ one: sql`1` })
        .from(author)
        .where(and(eq(author.userId, conversations.userId), eq(author.unitId, conversations.unitId))),
    ),
    exists(
      db()
        .select({ one: sql`1` })
        .from(reports)
        .innerJoin(tickets, eq(tickets.id, reports.ticketId))
        .innerJoin(units, eq(units.id, tickets.unitId))
        .where(and(eq(reports.conversationId, conversations.id), eq(tickets.status, "open"), SCOPES.manager(user))),
    ),
  );

export async function requireTicket(user: User, ticketId: string, action: TicketAction) {
  const [ticket] = user.role
    ? await db()
        .select({ id: tickets.id })
        .from(tickets)
        .innerJoin(units, eq(units.id, tickets.unitId))
        .where(and(eq(tickets.id, ticketId), SCOPES[user.role](user)))
    : [];
  const tie = user.role === "tenant" ? "household" : user.role;
  return enforce(ticket ? tie : null, action, "ticket");
}

function enforce(tie: Tie | null, action: Action, thing: "ticket" | "conversation") {
  const decision = decide(tie, action);
  if (decision === "hidden") throw new NotFoundError(thing);
  if (decision === "forbidden") throw new ForbiddenError(thing);
  return tie!;
}

// Tenants are tied to the tickets of their home, managers to those of their properties, and vendors
// to the jobs they took or are booked for, until the ticket is closed. An offer alone opens nothing.
export const SCOPES: Record<Role, (user: User) => SQL | undefined> = {
  tenant: (user) => member(user, eq(memberships.unitId, tickets.unitId)),
  manager: (user) => member(user, eq(memberships.propertyId, units.propertyId)),
  vendor: (user) =>
    and(
      eq(tickets.status, "open"),
      or(
        exists(
          db()
            .select({ one: sql`1` })
            .from(visits)
            .innerJoin(memberships, eq(memberships.vendorId, visits.vendorId))
            .where(and(eq(visits.ticketId, tickets.id), eq(visits.status, "booked"), eq(memberships.userId, user.id))),
        ),
        exists(
          db()
            .select({ one: sql`1` })
            .from(dispatches)
            .innerJoin(memberships, eq(memberships.vendorId, dispatches.vendorId))
            .where(and(eq(dispatches.ticketId, tickets.id), eq(memberships.userId, user.id))),
        ),
      ),
    ),
};

export const homesOf = (user: User) =>
  db()
    .select({ unitId: units.id, name: properties.name, unit: units.label })
    .from(memberships)
    .innerJoin(units, eq(units.id, memberships.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(eq(memberships.userId, user.id))
    .orderBy(properties.name, units.label);
