import "server-only";
import { and, eq, exists, sql, type SQL } from "drizzle-orm";
import type { Role, User } from "@/auth/identity";
import { NotFoundError } from "@/domain/errors";
import { db } from "./client";
import { conversations, memberships, properties, tickets, units, visits } from "./schema";

// Who may see what. The role comes from the identity provider, the homes, properties and companies
// come from this database and are looked up for every request, so moving out counts at once.
// Everything else is "not found": "forbidden" would confirm that it exists.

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
export async function requireConversation(user: User, conversationId: string) {
  const [conversation] = await db()
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.userId, user.id),
        member(user, eq(memberships.unitId, conversations.unitId)),
      ),
    );
  if (user.role !== "tenant" || !conversation) throw new NotFoundError("conversation");
}

// Tenants see the tickets of their home, managers those of their properties, and vendors the
// jobs they are booked for.
export async function requireTicket(user: User, ticketId: string, allowed: readonly Role[]) {
  const [ticket] =
    user.role && allowed.includes(user.role)
      ? await db()
          .select({ id: tickets.id })
          .from(tickets)
          .innerJoin(units, eq(units.id, tickets.unitId))
          .where(and(eq(tickets.id, ticketId), SCOPES[user.role](user)))
      : [];
  if (!ticket) throw new NotFoundError("ticket");
}

const SCOPES: Record<Role, (user: User) => SQL> = {
  tenant: (user) => member(user, eq(memberships.unitId, tickets.unitId)),
  manager: (user) => member(user, eq(memberships.propertyId, units.propertyId)),
  vendor: (user) =>
    exists(
      db()
        .select({ one: sql`1` })
        .from(visits)
        .innerJoin(memberships, eq(memberships.vendorId, visits.vendorId))
        .where(and(eq(visits.ticketId, tickets.id), eq(visits.status, "booked"), eq(memberships.userId, user.id))),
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
