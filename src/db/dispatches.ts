import "server-only";
import { randomUUID } from "node:crypto";
import { and, arrayContains, asc, desc, eq, exists, gt, isNull, lte, ne, notExists, notInArray, or, sql } from "drizzle-orm";
import type { BriefOutput } from "@/ai/output";
import type { User } from "@/auth/identity";
import { env } from "@/config/env";
import { offerMs, statusOf, type DispatchOutcome, type DispatchStep } from "@/domain/dispatch";
import { AlreadyBookedError, NotFoundError, OfferClosedError, TicketClosedError } from "@/domain/errors";
import { db, type Tx } from "./client";
import { writeDown } from "./mails";
import {
  dispatches,
  dispatchLog,
  dispatchOffers,
  memberships,
  properties,
  ticketEvents,
  tickets,
  units,
  vendors,
  visits,
} from "./schema";

// The rows of a search for a company. Whoever changes a run locks its ticket first, so closing the
// ticket, booking a visit, an answer and the worker go one after another. Times are those of the
// database, because several workers can run on machines whose clocks differ.

const timeScale = () => env().DISPATCH_TIME_SCALE;
const inMs = (ms: number) => sql`now() + make_interval(secs => ${ms / 1000}::float8)`;
const live = isNull(dispatches.outcome);
const openOffer = (dispatchId: string) => and(eq(dispatchOffers.dispatchId, dispatchId), isNull(dispatchOffers.answer));
const log = (tx: Tx, dispatchId: string, what: string, detail?: string) =>
  tx.insert(dispatchLog).values({ dispatchId, what, detail });

async function lockTicket(tx: Tx, ticketId: string) {
  const [ticket] = await tx
    .select({
      status: tickets.status,
      severity: tickets.severity,
      category: tickets.category,
      jurisdiction: properties.jurisdiction,
    })
    .from(tickets)
    .innerJoin(units, eq(units.id, tickets.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(eq(tickets.id, ticketId))
    .for("no key update", { of: tickets });
  if (!ticket) throw new NotFoundError("ticket");
  return ticket;
}

// ---- Start and stop ----

// A manager asks for it. The same request gives the same run, also after it has ended. Another request
// joins the run that is going on, because two managers may click at the same moment.
export async function requestDispatch(ticketId: string, requestId: string, userId: string) {
  return db().transaction(async (tx) => {
    const { status, severity } = await lockTicket(tx, ticketId);
    const of = and(eq(dispatches.ticketId, ticketId), or(eq(dispatches.requestId, requestId), live, eq(dispatches.outcome, "accepted")));
    const [known] = await tx
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(of)
      .orderBy(desc(eq(dispatches.requestId, requestId)))
      .limit(1);
    if (known) return { id: known.id, created: false };
    if (status !== "open") throw new TicketClosedError(status);
    const [visit] = await tx
      .select({ id: visits.id })
      .from(visits)
      .where(and(eq(visits.ticketId, ticketId), eq(visits.status, "booked")));
    if (visit && severity !== "emergency") throw new AlreadyBookedError();
    return { id: await start(tx, ticketId, requestId, userId), created: true };
  });
}

// For every report of an emergency, also a second one: after a search that found nobody, it starts
// another. The caller holds the lock on the ticket.
export async function startForEmergency(tx: Tx, ticketId: string) {
  const [run] = await tx
    .select({ id: dispatches.id, outcome: dispatches.outcome })
    .from(dispatches)
    .where(and(eq(dispatches.ticketId, ticketId), or(live, eq(dispatches.outcome, "accepted"))));
  if (!run) return void (await start(tx, ticketId, randomUUID(), null));
  if (run.outcome) return;
  // Somebody was asked while it was not urgent. They do not keep their eight hours.
  const sooner = inMs(offerMs("emergency", timeScale()));
  const [offer] = await tx
    .update(dispatchOffers)
    .set({ expiresAt: sooner })
    .where(and(openOffer(run.id), gt(dispatchOffers.expiresAt, sooner)))
    .returning({ id: dispatchOffers.id, expiresAt: dispatchOffers.expiresAt });
  if (offer) {
    await tx.update(dispatches).set({ runAt: offer.expiresAt }).where(eq(dispatches.id, run.id));
    // The first mail named a later time.
    await writeDown(tx, { kind: "offer", dispatchId: run.id, offerId: offer.id, key: `hurried:${offer.id}` });
    await log(tx, run.id, "hurried");
  }
  // Before an offer, the summary may be waiting for its next try.
  await tx.update(dispatches).set({ runAt: sql`least(${dispatches.runAt}, now())` }).where(and(eq(dispatches.id, run.id), ne(dispatches.step, "wait")));
}

async function start(tx: Tx, ticketId: string, requestId: string, startedBy: string | null) {
  const [run] = await tx.insert(dispatches).values({ ticketId, requestId, startedBy }).returning({ id: dispatches.id });
  await log(tx, run.id, "started");
  return run.id;
}

// The caller holds the lock on the ticket. A company that has the job already keeps it.
export async function stopDispatch(tx: Tx, ticketId: string, reason: string) {
  const [run] = await tx.select({ id: dispatches.id }).from(dispatches).where(and(eq(dispatches.ticketId, ticketId), live));
  if (run) await end(tx, run.id, ticketId, "stopped", reason);
}

// Every way to end, except for a company that says yes
async function end(tx: Tx, id: string, ticketId: string, outcome: Exclude<DispatchOutcome, "accepted">, detail?: string) {
  await tx.update(dispatchOffers).set({ answer: "withdrawn", answeredAt: sql`now()` }).where(openOffer(id));
  await tx
    .update(dispatches)
    .set({ outcome, endedAt: sql`now()`, leaseId: null, leaseUntil: null })
    .where(eq(dispatches.id, id));
  await log(tx, id, outcome, detail);
  if (outcome === "stopped") return;
  await tx.insert(ticketEvents).values({ ticketId, type: "vendor_not_found", occurredAt: sql`now()` });
  await writeDown(tx, { kind: "no_company", dispatchId: id, key: `no_company:${id}` });
}

// Emergencies that have no search at all, for example because they are older than this feature. Nothing
// would ever report them, so somebody has to look. True: one was found, and there may be more.
export async function startMissing(ticketId?: string) {
  const missing = and(
    eq(tickets.status, "open"),
    eq(tickets.severity, "emergency"),
    notExists(db().select({ one: sql`1` }).from(dispatches).where(eq(dispatches.ticketId, tickets.id))),
    ticketId ? eq(tickets.id, ticketId) : undefined,
  );
  return db().transaction(async (tx) => {
    const [ticket] = await tx.select({ id: tickets.id }).from(tickets).where(missing).limit(1).for("no key update", { skipLocked: true });
    if (!ticket) return false;
    await startForEmergency(tx, ticket.id);
    console.warn(`[${ticket.id}] an emergency had no search`);
    return true;
  });
}

// ---- The worker ----

export type Claim = { id: string; ticketId: string; step: DispatchStep; attempts: number; leaseId: string };

// Takes one run whose time has come. Workers skip what another one is taking, so they never wait for
// each other. A lease that has ended belongs to a worker that died.
export async function claimDispatch(leaseMs: number, ticketId?: string): Promise<Claim | undefined> {
  const next = db()
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        live,
        lte(dispatches.runAt, sql`now()`),
        or(isNull(dispatches.leaseUntil), lte(dispatches.leaseUntil, sql`now()`)),
        ticketId ? eq(dispatches.ticketId, ticketId) : undefined,
      ),
    )
    .orderBy(asc(dispatches.runAt))
    .limit(1)
    .for("update", { skipLocked: true });
  const [claim] = await db()
    .update(dispatches)
    .set({ leaseId: randomUUID(), leaseUntil: inMs(leaseMs), attempts: sql`${dispatches.attempts} + 1` })
    // "=", not "in": Postgres could run a subquery with a lock more than once.
    .where(eq(dispatches.id, sql`(${next})`))
    .returning({
      id: dispatches.id,
      ticketId: dispatches.ticketId,
      step: dispatches.step,
      attempts: dispatches.attempts,
      leaseId: sql<string>`${dispatches.leaseId}`,
    });
  return claim;
}

// Runs the work only while the run still belongs to this worker. Otherwise somebody else went on, or a
// person answered, and what this worker found out is worth nothing any more.
async function withLease(claim: Claim, work: (tx: Tx, ticket: Awaited<ReturnType<typeof lockTicket>>) => Promise<void>) {
  await db().transaction(async (tx) => {
    const ticket = await lockTicket(tx, claim.ticketId);
    const [mine] = await tx
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(and(eq(dispatches.id, claim.id), eq(dispatches.leaseId, claim.leaseId)))
      .for("update");
    if (mine) await work(tx, ticket);
  });
}

const goTo = (step: DispatchStep, runAt = sql`now()`) => ({ step, runAt, attempts: 0, leaseId: null, leaseUntil: null });

export const saveSummary = (claim: Claim, summary: BriefOutput | null, reason?: string) =>
  withLease(claim, async (tx) => {
    await tx.update(dispatches).set({ ...goTo("offer"), summary }).where(eq(dispatches.id, claim.id));
    await log(tx, claim.id, summary ? "summarized" : "summary_skipped", reason);
  });

export const retryLater = (claim: Claim, delayMs: number, reason: string) =>
  withLease(claim, async (tx) => {
    await tx
      .update(dispatches)
      .set({ runAt: inMs(delayMs), leaseId: null, leaseUntil: null })
      .where(eq(dispatches.id, claim.id));
    await log(tx, claim.id, "retry", `${claim.step} ${claim.attempts}: ${reason}`);
  });

export const giveUp = (claim: Claim, reason: string) =>
  withLease(claim, (tx) => end(tx, claim.id, claim.ticketId, "failed", `${claim.step}: ${reason}`));

// Asks the next company of the trade. Those with the fewest open jobs come first.
export const offerToNext = (claim: Claim) =>
  withLease(claim, async (tx, { severity, category, jurisdiction }) => {
    const asked = tx.select({ id: dispatchOffers.vendorId }).from(dispatchOffers).where(eq(dispatchOffers.dispatchId, claim.id));
    const jobs = sql`(select count(*) from ${dispatches} join ${tickets} on ${tickets.id} = ${dispatches.ticketId}
      where ${dispatches.vendorId} = ${vendors.id} and ${tickets.status} = 'open')`;
    const [vendor] = await tx
      .select({ id: vendors.id, name: vendors.name })
      .from(vendors)
      .where(and(arrayContains(vendors.trades, [category]), eq(vendors.jurisdiction, jurisdiction), notInArray(vendors.id, asked)))
      .orderBy(asc(jobs), asc(vendors.id))
      .limit(1);
    if (!vendor) return end(tx, claim.id, claim.ticketId, "nobody");
    const [offer] = await tx
      .insert(dispatchOffers)
      .values({ dispatchId: claim.id, vendorId: vendor.id, expiresAt: inMs(offerMs(severity, timeScale())) })
      .returning({ id: dispatchOffers.id, expiresAt: dispatchOffers.expiresAt });
    await writeDown(tx, { kind: "offer", dispatchId: claim.id, offerId: offer.id, key: `offer:${offer.id}` });
    await tx.update(dispatches).set(goTo("wait", sql`${offer.expiresAt.toISOString()}::timestamptz`)).where(eq(dispatches.id, claim.id));
    await log(tx, claim.id, "offered", vendor.name);
  });

// The time of an offer is over, and nobody answered.
export const expireOffer = (claim: Claim) =>
  withLease(claim, async (tx) => {
    const [late] = await tx
      .update(dispatchOffers)
      .set({ answer: "expired", answeredAt: sql`now()` })
      .where(openOffer(claim.id))
      .returning({ vendorId: dispatchOffers.vendorId });
    await tx.update(dispatches).set(goTo("offer")).where(eq(dispatches.id, claim.id));
    if (late) await log(tx, claim.id, "expired");
  });

// ---- Companies ----

const worksFor = (user: User, vendorId: typeof dispatchOffers.vendorId | typeof dispatches.vendorId) =>
  exists(
    db()
      .select({ one: sql`1` })
      .from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.vendorId, vendorId))),
  );

// What a company may know before it says yes: the job, but not whose home it is.
export async function offersFor(user: User) {
  if (user.role !== "vendor") return [];
  return db()
    .select({
      id: dispatchOffers.id,
      expiresAt: dispatchOffers.expiresAt,
      category: tickets.category,
      severity: tickets.severity,
      property: properties.name,
      timeZone: properties.timeZone,
      summary: dispatches.summary,
    })
    .from(dispatchOffers)
    .innerJoin(dispatches, eq(dispatches.id, dispatchOffers.dispatchId))
    .innerJoin(tickets, eq(tickets.id, dispatches.ticketId))
    .innerJoin(units, eq(units.id, tickets.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(and(isNull(dispatchOffers.answer), gt(dispatchOffers.expiresAt, sql`now()`), worksFor(user, dispatchOffers.vendorId)))
    .orderBy(asc(dispatchOffers.expiresAt));
}

// Open jobs that a company of this user took. Now it has to know where.
export async function jobsFor(user: User) {
  if (user.role !== "vendor") return [];
  return db()
    .select({
      id: tickets.id,
      category: tickets.category,
      severity: tickets.severity,
      property: properties.name,
      unit: units.label,
      summary: dispatches.summary,
    })
    .from(dispatches)
    .innerJoin(tickets, eq(tickets.id, dispatches.ticketId))
    .innerJoin(units, eq(units.id, tickets.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(and(eq(tickets.status, "open"), worksFor(user, dispatches.vendorId)))
    .orderBy(desc(tickets.severity), asc(dispatches.endedAt));
}

// Only people of the company that was asked. For everybody else the offer does not exist.
export async function requireOffer(user: User, offerId: string) {
  const [offer] =
    user.role === "vendor"
      ? await db()
          .select({ dispatchId: dispatches.id, ticketId: dispatches.ticketId, vendorId: vendors.id, vendor: vendors.name })
          .from(dispatchOffers)
          .innerJoin(dispatches, eq(dispatches.id, dispatchOffers.dispatchId))
          .innerJoin(vendors, eq(vendors.id, dispatchOffers.vendorId))
          .where(and(eq(dispatchOffers.id, offerId), worksFor(user, dispatchOffers.vendorId)))
      : [];
  if (!offer) throw new NotFoundError("offer");
  return offer;
}

// Yes or no from a company. The same answer again changes nothing. An offer that has ended, for
// whatever reason, cannot be taken.
export async function answerOffer(user: User, offerId: string, accept: boolean) {
  const { dispatchId, ticketId, vendorId, vendor } = await requireOffer(user, offerId);
  const answer = accept ? ("accepted" as const) : ("declined" as const);
  // Where the job is, but only for a company that has it
  const result = { answer, ticketId: accept ? ticketId : null };
  return db().transaction(async (tx) => {
    await lockTicket(tx, ticketId);
    // clock_timestamp(), because now() is the time before the wait for the lock
    const [taken] = await tx
      .update(dispatchOffers)
      .set({ answer, answeredAt: sql`now()`, answeredBy: user.id })
      .where(and(eq(dispatchOffers.id, offerId), isNull(dispatchOffers.answer), gt(dispatchOffers.expiresAt, sql`clock_timestamp()`)))
      .returning({ id: dispatchOffers.id });
    if (!taken) {
      const [offer] = await tx.select({ answer: dispatchOffers.answer }).from(dispatchOffers).where(eq(dispatchOffers.id, offerId));
      if (offer.answer !== answer) throw new OfferClosedError();
      return result;
    }
    await log(tx, dispatchId, answer, vendor);
    if (!accept) {
      await tx.update(dispatches).set(goTo("offer")).where(eq(dispatches.id, dispatchId));
      return result;
    }
    await tx
      .update(dispatches)
      .set({ outcome: "accepted", vendorId, endedAt: sql`now()`, leaseId: null, leaseUntil: null })
      .where(eq(dispatches.id, dispatchId));
    // From now on only this company can be booked for the ticket.
    await tx.delete(visits).where(and(eq(visits.ticketId, ticketId), eq(visits.status, "held"), ne(visits.vendorId, vendorId)));
    await tx.insert(ticketEvents).values({ ticketId, type: "vendor_accepted", detail: vendor, occurredAt: sql`now()` });
    return result;
  });
}

// ---- What people see ----

// The run with this id, or the newest one of the ticket
export async function findDispatch(ticketId: string, dispatchId?: string) {
  const [run] = await db()
    .select({
      id: dispatches.id,
      step: dispatches.step,
      outcome: dispatches.outcome,
      vendor: vendors.name,
      startedAt: dispatches.startedAt,
      endedAt: dispatches.endedAt,
      late: isLate,
    })
    .from(dispatches)
    .leftJoin(vendors, eq(vendors.id, dispatches.vendorId))
    .where(and(eq(dispatches.ticketId, ticketId), dispatchId ? eq(dispatches.id, dispatchId) : undefined))
    .orderBy(desc(dispatches.startedAt))
    .limit(1);
  if (!run) return undefined;
  const { step, outcome, ...rest } = run;
  const history = await db()
    .select({ what: dispatchLog.what, detail: dispatchLog.detail, at: dispatchLog.occurredAt })
    .from(dispatchLog)
    .where(eq(dispatchLog.dispatchId, run.id))
    .orderBy(asc(dispatchLog.seq));
  return { ...rest, status: statusOf(step, outcome), history };
}

// Due for two minutes and nobody works on it: the worker is not running.
const isLate = sql<boolean>`(${dispatches.outcome} is null and greatest(${dispatches.runAt}, ${dispatches.leaseUntil}) < now() - interval '2 minutes')`;

// Tickets for which a person has to find a company: the last search ended without one, or stands still.
export async function ticketsNeedingHelp(ticketIds: string[]) {
  if (ticketIds.length === 0) return new Set<string>();
  const rows = await db()
    .selectDistinctOn([dispatches.ticketId], { ticketId: dispatches.ticketId, outcome: dispatches.outcome, late: isLate })
    .from(dispatches)
    .where(sql`${dispatches.ticketId} in ${ticketIds}`)
    .orderBy(dispatches.ticketId, desc(dispatches.startedAt));
  return new Set(rows.filter(({ outcome, late }) => outcome === "nobody" || outcome === "failed" || late).map((r) => r.ticketId));
}
