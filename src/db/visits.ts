import "server-only";
import { and, arrayContains, asc, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import {
  AlreadyBookedError,
  HoldExpiredError,
  NotFoundError,
  TicketClosedError,
  WindowNotOfferedError,
  WindowTakenError,
} from "@/domain/errors";
import { offeredWindows } from "@/domain/visits";
import { db, type Tx } from "./client";
import { stopDispatch } from "./dispatches";
import { dispatches, properties, ticketDeadlines, ticketEvents, tickets, units, vendors, visits } from "./schema";

const HOLD_MINUTES = 5;
const inFiveMinutes = sql`now() + make_interval(mins => ${HOLD_MINUTES})`;

const held = (ticketId: string) => and(eq(visits.ticketId, ticketId), eq(visits.status, "held"));
const booked = (ticketId: string) => and(eq(visits.ticketId, ticketId), eq(visits.status, "booked"));
const shown = { id: visits.id, startsAt: visits.startsAt, endsAt: visits.endsAt };

const ticketOf = (tx: Tx | ReturnType<typeof db>, ticketId: string) =>
  tx
    .select({
      status: tickets.status,
      severity: tickets.severity,
      category: tickets.category,
      jurisdiction: properties.jurisdiction,
      timeZone: properties.timeZone,
      home: properties.name,
      unit: units.label,
      // The company that took the job, if there is one
      assigned: sql<string | null>`(select ${dispatches.vendorId} from ${dispatches} where ${dispatches.ticketId} = ${tickets.id} and ${dispatches.outcome} = 'accepted')`,
    })
    .from(tickets)
    .innerJoin(units, eq(units.id, tickets.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(eq(tickets.id, ticketId));
type Ticket = Awaited<ReturnType<typeof ticketOf>>[number];

// Everything that changes the visit of a ticket goes one after another, also closing the ticket.
async function lockTicket(tx: Tx, ticketId: string) {
  const [ticket] = await ticketOf(tx, ticketId).for("no key update", { of: tickets });
  if (!ticket) throw new NotFoundError("ticket");
  if (ticket.status !== "open") throw new TicketClosedError(ticket.status);
  return ticket;
}

// An emergency does not wait for a window, and a closed ticket needs none.
const windowsFor = ({ status, severity, timeZone }: Ticket, now: Date) =>
  status === "open" && severity !== "emergency" ? offeredWindows(timeZone, now) : [];

const vendorsFor = (tx: Tx | ReturnType<typeof db>, { category, jurisdiction, assigned }: Ticket) =>
  tx
    .select({ id: vendors.id })
    .from(vendors)
    .where(assigned ? eq(vendors.id, assigned) : and(arrayContains(vendors.trades, [category]), eq(vendors.jurisdiction, jurisdiction)))
    .orderBy(asc(vendors.id));

// What the tenant can choose. A window is free if any vendor of the trade is free.
export async function visitOptions(ticketId: string, now = new Date()) {
  const [ticket] = await ticketOf(db(), ticketId);
  if (!ticket) throw new NotFoundError("ticket");
  const [visit] = await db().select(shown).from(visits).where(booked(ticketId));
  if (visit) return { visit, hold: null, windows: [] };

  const [hold] = await db()
    .select({ ...shown, expiresAt: visits.expiresAt })
    .from(visits)
    .where(and(held(ticketId), gt(visits.expiresAt, sql`now()`)))
    .orderBy(sql`${visits.expiresAt} desc`)
    .limit(1);
  const offered = windowsFor(ticket, now);
  const team = (await vendorsFor(db(), ticket)).map((v) => v.id);
  if (offered.length === 0 || team.length === 0) return { visit: null, hold: hold ?? null, windows: [] };

  const busy = await db()
    .select({ startsAt: visits.startsAt, count: sql<number>`count(*)::int` })
    .from(visits)
    .where(
      and(
        inArray(visits.vendorId, team),
        inArray(visits.startsAt, offered.map((w) => w.startsAt)),
        // The tenant's own hold does not make a window look taken.
        ne(visits.ticketId, ticketId),
        or(eq(visits.status, "booked"), gt(visits.expiresAt, sql`now()`)),
      ),
    )
    .groupBy(visits.startsAt);
  const [due] = await db()
    .select({ at: ticketDeadlines.dueAt })
    .from(ticketDeadlines)
    .where(and(eq(ticketDeadlines.ticketId, ticketId), eq(ticketDeadlines.kind, "complete")));
  const windows = offered.map((window) => ({
    ...window,
    free: (busy.find((b) => b.startsAt.getTime() === window.startsAt.getTime())?.count ?? 0) < team.length,
    afterDeadline: due !== undefined && window.endsAt > due.at,
  }));
  return { visit: null, hold: hold ?? null, windows };
}

// Keeps a window for this ticket for a few minutes, while the tenant reads the summary.
export async function holdVisit(ticketId: string, startsAt: Date, now = new Date()) {
  return db().transaction(async (tx) => {
    const ticket = await lockTicket(tx, ticketId);
    const [visit] = await tx.select(shown).from(visits).where(booked(ticketId));
    if (visit) throw new AlreadyBookedError();
    const window = windowsFor(ticket, now).find((w) => w.startsAt.getTime() === startsAt.getTime());
    if (!window) throw new WindowNotOfferedError();

    const hold = (await renew(tx, ticketId, startsAt)) ?? (await takeWindow(tx, ticketId, ticket, window));
    if (!hold) throw new WindowTakenError();
    // Only now is the earlier window given back. Somebody who takes it at this moment has locked
    // the row, and waiting for them could end in a deadlock.
    const earlier = tx
      .select({ id: visits.id })
      .from(visits)
      .where(and(held(ticketId), ne(visits.id, hold.id)))
      .for("update", { skipLocked: true });
    await tx.delete(visits).where(inArray(visits.id, earlier));
    return hold;
  });
}

const heldVisit = { ...shown, expiresAt: visits.expiresAt };

async function renew(tx: Tx, ticketId: string, startsAt: Date) {
  const [hold] = await tx
    .update(visits)
    .set({ expiresAt: inFiveMinutes })
    .where(and(held(ticketId), eq(visits.startsAt, startsAt)))
    .returning(heldVisit);
  return hold;
}

// One vendor can have one row per window, so a single statement decides who gets it.
async function takeWindow(tx: Tx, ticketId: string, ticket: Ticket, window: { startsAt: Date; endsAt: Date }) {
  for (const { id: vendorId } of await vendorsFor(tx, ticket)) {
    const [hold] = await tx
      .insert(visits)
      .values({ vendorId, ticketId, ...window, expiresAt: inFiveMinutes })
      .onConflictDoUpdate({
        target: [visits.vendorId, visits.startsAt],
        // A new id, so the ticket that held it before cannot confirm it.
        set: { id: sql`excluded.id`, ticketId, expiresAt: sql`excluded.expires_at`, createdAt: sql`now()` },
        setWhere: and(eq(visits.status, "held"), lt(visits.expiresAt, sql`now()`)),
      })
      .returning(heldVisit);
    if (hold) return hold;
  }
  return undefined;
}

// Turns a hold into a visit. The same hold can be confirmed again and gives the same visit.
export async function confirmVisit(ticketId: string, holdId: string, now = new Date()) {
  return db().transaction(async (tx) => {
    const { severity } = await lockTicket(tx, ticketId);
    const [earlier] = await tx.select(shown).from(visits).where(booked(ticketId));
    if (earlier?.id === holdId) return { visit: earlier, created: false };
    if (earlier) throw new AlreadyBookedError();

    const [visit] = await tx
      .update(visits)
      .set({ status: "booked", expiresAt: null })
      .where(and(held(ticketId), eq(visits.id, holdId), gt(visits.expiresAt, sql`now()`)))
      .returning(shown);
    if (!visit) throw new HoldExpiredError();
    await tx
      .insert(ticketEvents)
      .values({ ticketId, type: "visit_booked", detail: visit.startsAt.toISOString(), occurredAt: now });
    await tx.update(tickets).set({ updatedAt: now }).where(eq(tickets.id, ticketId));
    // Somebody comes, so nobody else has to be asked. An emergency does not wait for that day.
    if (severity !== "emergency") await stopDispatch(tx, ticketId, "visit booked");
    return { visit, created: true };
  });
}

// For a ticket that was closed. A visit that has begun stays as history.
export async function cancelVisits(tx: Tx, ticketId: string, now: Date) {
  const gone = await tx
    .delete(visits)
    .where(and(eq(visits.ticketId, ticketId), or(eq(visits.status, "held"), gt(visits.startsAt, now))))
    .returning({ status: visits.status, startsAt: visits.startsAt });
  const events = gone
    .filter((visit) => visit.status === "booked")
    .map(({ startsAt }) => ({ ticketId, type: "visit_cancelled" as const, detail: startsAt.toISOString(), occurredAt: now }));
  if (events.length > 0) await tx.insert(ticketEvents).values(events);
}

export async function visitForCalendar(ticketId: string) {
  const [ticket] = await ticketOf(db(), ticketId);
  if (!ticket) throw new NotFoundError("ticket");
  const [visit] = await db().select({ ...shown, createdAt: visits.createdAt }).from(visits).where(booked(ticketId));
  if (!visit) throw new NotFoundError("visit");
  return { ...visit, summary: "Repair visit", location: `${ticket.home}, unit ${ticket.unit}` };
}
