import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { MailKind } from "@/domain/mail";
import { db, type Tx } from "./client";
import { dispatches, dispatchLog, dispatchOffers, mails, properties, tickets, units, vendors } from "./schema";

// Mail is written down in the transaction of what it reports, and sent later by the worker. So there is
// no mail about something that was rolled back, and nothing happens without its mail.

type NewMail = { kind: MailKind; dispatchId: string; offerId?: string; key: string };

// The key says what the mail is about. It is ours, so writing the same mail twice changes nothing.
export const writeDown = (tx: Tx, mail: NewMail) => tx.insert(mails).values(mail).onConflictDoNothing({ target: mails.key });

export type MailClaim = { id: string; kind: MailKind; dispatchId: string; offerId: string | null; attempts: number; leaseId: string };

// Takes one mail that is due. No mail waits for another one: each of them stands for itself, and one
// that cannot be sent must not hold up the others.
export async function claimMail(leaseMs: number, dispatchId?: string): Promise<MailClaim | undefined> {
  const next = db()
    .select({ id: mails.id })
    .from(mails)
    .where(
      and(
        eq(mails.status, "waiting"),
        lte(mails.runAt, sql`now()`),
        or(isNull(mails.leaseUntil), lte(mails.leaseUntil, sql`now()`)),
        dispatchId ? eq(mails.dispatchId, dispatchId) : undefined,
      ),
    )
    .orderBy(asc(mails.runAt))
    .limit(1)
    .for("update", { skipLocked: true });
  const [claim] = await db()
    .update(mails)
    .set({ leaseId: randomUUID(), leaseUntil: inMs(leaseMs), attempts: sql`${mails.attempts} + 1` })
    .where(eq(mails.id, sql`(${next})`))
    .returning({
      id: mails.id,
      kind: mails.kind,
      dispatchId: mails.dispatchId,
      offerId: mails.offerId,
      attempts: mails.attempts,
      leaseId: sql<string>`${mails.leaseId}`,
    });
  return claim;
}

// Read when the mail goes out and not when it was written down. So it goes to the address of today, and
// only if it still helps: an offer can be over, and a company can have been found.
export async function mailFacts({ id, kind }: MailClaim) {
  const [row] = await db()
    .select({
      category: tickets.category,
      severity: tickets.severity,
      property: properties.name,
      unit: units.label,
      timeZone: properties.timeZone,
      ticketId: tickets.id,
      expiresAt: dispatchOffers.expiresAt,
      vendorEmail: vendors.email,
      propertyEmail: properties.email,
      offerOpen: sql<boolean>`coalesce(${dispatchOffers.answer} is null and ${dispatchOffers.expiresAt} > now(), false)`,
      helpNeeded: sql<boolean>`${tickets.status} = 'open' and not exists (
        select 1 from ${dispatches} newer where newer.ticket_id = ${tickets.id} and (newer.outcome is null or newer.outcome = 'accepted'))`,
    })
    .from(mails)
    .innerJoin(dispatches, eq(dispatches.id, mails.dispatchId))
    .innerJoin(tickets, eq(tickets.id, dispatches.ticketId))
    .innerJoin(units, eq(units.id, tickets.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .leftJoin(dispatchOffers, eq(dispatchOffers.id, mails.offerId))
    .leftJoin(vendors, eq(vendors.id, dispatchOffers.vendorId))
    .where(eq(mails.id, id));
  const { vendorEmail, propertyEmail, offerOpen, helpNeeded, ...facts } = row;
  return { ...facts, kind, to: kind === "offer" ? vendorEmail : propertyEmail, useful: kind === "offer" ? offerOpen : helpNeeded };
}

const mine = (claim: MailClaim) => and(eq(mails.id, claim.id), eq(mails.leaseId, claim.leaseId));

export async function retryMail(claim: MailClaim, delayMs: number, reason: string) {
  await db().update(mails).set({ runAt: inMs(delayMs), leaseId: null, leaseUntil: null, lastError: reason }).where(mine(claim));
}

export async function finishMail(claim: MailClaim, status: "sent" | "dropped" | "dead", lastError?: string) {
  await db().transaction(async (tx) => {
    const [done] = await tx
      .update(mails)
      .set({ status, finishedAt: sql`now()`, leaseId: null, leaseUntil: null, lastError })
      .where(mine(claim))
      .returning({ id: mails.id });
    // For the manager: this company does not know that it was asked.
    if (done && status === "dead") await tx.insert(dispatchLog).values({ dispatchId: claim.dispatchId, what: "mail_failed", detail: claim.kind });
  });
}

const inMs = (ms: number) => sql`now() + make_interval(secs => ${ms / 1000}::float8)`;

// ---- For the person who decides about dead mail ----

export const deadMails = () =>
  db()
    .select({ id: mails.id, kind: mails.kind, attempts: mails.attempts, lastError: mails.lastError, finishedAt: mails.finishedAt })
    .from(mails)
    .where(eq(mails.status, "dead"))
    .orderBy(asc(mails.finishedAt));

export async function countMails() {
  const rows = await db()
    .select({ status: mails.status, count: sql<number>`count(*)::int` })
    .from(mails)
    .groupBy(mails.status);
  return Object.fromEntries(rows.map(({ status, count }) => [status, count]));
}

// After the cause is fixed. The id stays the same, and what is too late by now is dropped and not sent.
export async function retryDeadMails(id?: string) {
  const rows = await db()
    .update(mails)
    .set({ status: "waiting", attempts: 0, runAt: sql`now()`, finishedAt: null })
    .where(and(eq(mails.status, "dead"), id ? eq(mails.id, id) : undefined))
    .returning({ id: mails.id });
  return rows.length;
}
