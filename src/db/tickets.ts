import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { deadlinesFor, type Deadline } from "@/domain/deadlines";
import {
  NotFoundError,
  PossibleDuplicateError,
  RequestIdReusedError,
  TicketClosedError,
} from "@/domain/errors";
import type { Room } from "@/domain/rooms";
import { triage, type SafetyAnswers, type Triage } from "@/domain/triage";
import { isMoreSevere, TRIGGERS, type Category, type Jurisdiction } from "@/domain/types";
import { db, type Tx } from "./client";
import { startForEmergency, stopDispatch } from "./dispatches";
import { conversations, photos, properties, reports, ticketDeadlines, ticketEvents, tickets, units } from "./schema";
import { cancelVisits } from "./visits";

type Ticket = typeof tickets.$inferSelect;

export type ReportInput = {
  unitId: string;
  userId: string;
  clientRequestId: string;
  conversationId?: string;
  photoIds?: string[];
  category: Category;
  room?: Room | null;
  description: string;
  safety: SafetyAnswers;
  // The tenant's answer after a possible duplicate: an open ticket id, or "none".
  sameAs?: string;
};

// Stores one report and connects it to exactly one ticket.
export async function submitReport(input: ReportInput, now = new Date()) {
  return db().transaction(async (tx) => {
    // Reports for one unit are handled one after another. Otherwise two roommates who
    // report the same leak at the same moment would both find no open ticket.
    const [unit] = await tx
      .select({ id: units.id, jurisdiction: properties.jurisdiction, timeZone: properties.timeZone })
      .from(units)
      .innerJoin(properties, eq(properties.id, units.propertyId))
      .where(eq(units.id, input.unitId))
      .for("no key update", { of: units });
    if (!unit) throw new NotFoundError("unit");

    const fingerprint = fingerprintOf(input);
    const [earlier] = await tx
      .select()
      .from(reports)
      .where(
        and(eq(reports.unitId, unit.id), eq(reports.clientRequestId, input.clientRequestId)),
      );
    if (earlier) {
      if (earlier.fingerprint !== fingerprint || earlier.userId !== input.userId) throw new RequestIdReusedError();
      return { reportId: earlier.id, ticketId: earlier.ticketId, created: false };
    }

    if (input.conversationId) await markReported(tx, input.conversationId, input);
    const result = triage({ ...input, ...unit, now });
    const existing = await findTicketFor(tx, input, result);
    const ticketId = existing
      ? await reportAgain(tx, existing, result, unit.jurisdiction, now)
      : await openTicket(tx, unit, result, now);

    const [report] = await tx
      .insert(reports)
      .values({
        ticketId,
        unitId: unit.id,
        userId: input.userId,
        clientRequestId: input.clientRequestId,
        conversationId: input.conversationId,
        fingerprint,
        description: input.description,
        room: input.room,
        safety: input.safety,
        reportedAt: now,
      })
      .returning({ id: reports.id });
    if (input.conversationId && input.photoIds?.length) {
      // A photo that is gone or was not checked is left out. It must not stop the report.
      await tx
        .update(photos)
        .set({ reportId: report.id })
        .where(
          and(
            inArray(photos.id, input.photoIds),
            eq(photos.conversationId, input.conversationId),
            eq(photos.status, "stored"),
            isNull(photos.reportId),
          ),
        );
    }
    return { reportId: report.id, ticketId, created: true };
  });
}

async function markReported(tx: Tx, conversationId: string, { unitId, userId }: ReportInput) {
  const marked = await tx
    .update(conversations)
    .set({ status: "reported" })
    .where(
      and(eq(conversations.id, conversationId), eq(conversations.unitId, unitId), eq(conversations.userId, userId)),
    )
    .returning({ id: conversations.id });
  if (marked.length === 0) throw new NotFoundError("conversation");
}

function fingerprintOf({ category, room, conversationId, photoIds, description, safety, sameAs }: ReportInput) {
  const parts = [category, description, ...TRIGGERS.map((t) => safety[t]), sameAs ?? null];
  // Added only when present, so the hash of a report without them stays the same.
  if (room) parts.push(room);
  if (conversationId) parts.push(conversationId);
  if (photoIds?.length) parts.push(...photoIds);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// Returns the open ticket this report belongs to, or undefined to open a new one.
async function findTicketFor(tx: Tx, input: ReportInput, result: Triage) {
  if (input.sameAs === "none") return undefined;

  if (input.sameAs) {
    const [chosen] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, input.sameAs), eq(tickets.unitId, input.unitId)))
      .for("update");
    if (!chosen) throw new NotFoundError("ticket");
    if (chosen.status !== "open") throw new TicketClosedError(chosen.status);
    return chosen;
  }

  // Locked, so a ticket cannot be closed while this report is being added to it.
  const open = await tx
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.unitId, input.unitId),
        eq(tickets.category, result.category),
        eq(tickets.status, "open"),
      ),
    )
    .orderBy(asc(tickets.openedAt), asc(tickets.id))
    .for("update");
  if (open.length === 0) return undefined;

  // An emergency never waits for an answer. It joins the open ticket and raises its severity.
  if (result.severity === "emergency") return open[0];
  throw new PossibleDuplicateError(open);
}

async function openTicket(
  tx: Tx,
  unit: { id: string; jurisdiction: Jurisdiction },
  result: Triage,
  now: Date,
) {
  const [ticket] = await tx
    .insert(tickets)
    .values({ ...result, unitId: unit.id, openedAt: now, updatedAt: now })
    .returning({ id: tickets.id });
  await saveDeadlines(tx, ticket.id, deadlinesFor(unit.jurisdiction, result.severity, now));
  await tx.insert(ticketEvents).values({ ticketId: ticket.id, type: "opened", occurredAt: now });
  // In the same transaction: there is no emergency without a search, and no search without a ticket.
  if (result.severity === "emergency") await startForEmergency(tx, ticket.id);
  return ticket.id;
}

async function reportAgain(
  tx: Tx,
  ticket: Ticket,
  result: Triage,
  jurisdiction: Jurisdiction,
  now: Date,
) {
  const raised = isMoreSevere(result.severity, ticket.severity);
  await tx
    .update(tickets)
    .set({
      // Severity only goes up. A calmer second report does not cancel an emergency.
      severity: raised ? result.severity : ticket.severity,
      triggers: TRIGGERS.filter((t) => ticket.triggers.includes(t) || result.triggers.includes(t)),
      updatedAt: now,
    })
    .where(eq(tickets.id, ticket.id));
  await tx
    .insert(ticketEvents)
    .values({ ticketId: ticket.id, type: "reported_again", occurredAt: now });

  if (raised) {
    await saveDeadlines(tx, ticket.id, deadlinesFor(jurisdiction, result.severity, now));
    await tx.insert(ticketEvents).values({
      ticketId: ticket.id,
      type: "severity_raised",
      detail: `${ticket.severity} -> ${result.severity}`,
      occurredAt: now,
    });
  }
  if (result.severity === "emergency") await startForEmergency(tx, ticket.id);
  return ticket.id;
}

// A new deadline replaces an old one only if it is earlier.
async function saveDeadlines(tx: Tx, ticketId: string, deadlines: Deadline[]) {
  await tx
    .insert(ticketDeadlines)
    .values(deadlines.map((deadline) => ({ ticketId, ...deadline })))
    .onConflictDoUpdate({
      target: [ticketDeadlines.ticketId, ticketDeadlines.kind],
      set: {
        dueAt: sql`excluded.due_at`,
        ruleId: sql`excluded.rule_id`,
        ruleVersion: sql`excluded.rule_version`,
        basis: sql`excluded.basis`,
        citation: sql`excluded.citation`,
        sourceUrl: sql`excluded.source_url`,
        verified: sql`excluded.verified`,
      },
      setWhere: sql`excluded.due_at < ${ticketDeadlines.dueAt}`,
    });
}

const RECENT_DAYS = 90;

// Tickets that a new problem in this home may belong to: open ones first, then recent repairs.
// Only status, dates and rooms, because a roommate or an earlier tenant may have written the report.
export async function relatedTickets(unitId: string, category: Category, now = new Date()) {
  const since = new Date(now.getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000);
  const { id, status, openedAt, closedAt } = tickets;
  const name = sql`${reports.room}::text`;
  const rooms = sql<Room[]>`coalesce(array_agg(distinct ${name}) filter (where ${reports.room} is not null), '{}')`;
  const rows = await db()
    .select({ id, status, rooms, openedAt, closedAt })
    .from(tickets)
    .leftJoin(reports, eq(reports.ticketId, id))
    .where(
      and(
        eq(tickets.unitId, unitId),
        eq(tickets.category, category),
        or(eq(status, "open"), and(eq(status, "resolved"), gte(closedAt, since))),
      ),
    )
    .groupBy(id)
    .orderBy(asc(status), desc(openedAt), asc(id))
    .limit(5);
  return rows.map((row) => ({ ...row, status: row.status as "open" | "resolved" }));
}

export async function getTicket(ticketId: string) {
  const ticket = await db().query.tickets.findFirst({
    where: eq(tickets.id, ticketId),
    with: {
      deadlines: { columns: { ticketId: false }, orderBy: [asc(ticketDeadlines.dueAt)] },
      reports: {
        columns: { id: true, userId: true, room: true, description: true, reportedAt: true },
        orderBy: [asc(reports.reportedAt), asc(reports.id)],
      },
      events: {
        columns: { type: true, detail: true, occurredAt: true },
        orderBy: [asc(ticketEvents.occurredAt), asc(ticketEvents.type)],
      },
    },
  });
  if (!ticket) throw new NotFoundError("ticket");
  return ticket;
}

export async function closeTicket(
  ticketId: string,
  status: "resolved" | "cancelled",
  now = new Date(),
) {
  await db().transaction(async (tx) => {
    // Only an open ticket changes, so parallel requests close it once.
    const closed = await tx
      .update(tickets)
      .set({ status, closedAt: now, updatedAt: now })
      .where(and(eq(tickets.id, ticketId), eq(tickets.status, "open")))
      .returning({ id: tickets.id });
    if (closed.length > 0) {
      await tx
        .insert(ticketEvents)
        .values({ ticketId, type: "closed", detail: status, occurredAt: now });
      await cancelVisits(tx, ticketId, now);
      await stopDispatch(tx, ticketId, "ticket closed");
      return;
    }
    const [current] = await tx
      .select({ status: tickets.status })
      .from(tickets)
      .where(eq(tickets.id, ticketId));
    if (!current) throw new NotFoundError("ticket");
    if (current.status !== status) throw new TicketClosedError(current.status);
  });
  return getTicket(ticketId);
}
