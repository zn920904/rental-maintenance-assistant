import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import TicketPage from "@/app/tickets/[ticketId]/page";
import type { User } from "@/auth/identity";
import { db } from "@/db/client";
import { answerOffer, offersFor, requestDispatch, startMissing } from "@/db/dispatches";
import { claimMail, finishMail, retryDeadMails, retryMail, writeDown } from "@/db/mails";
import { dispatches, dispatchLog, dispatchOffers, mails, memberships, properties, tickets, units, vendors } from "@/db/schema";
import { closeTicket, submitReport } from "@/db/tickets";
import { workOnce } from "@/dispatch/worker";
import { MAIL_ATTEMPTS } from "@/domain/mail";
import { mailOnce } from "@/mail/worker";
import { MailRefusedError, type Mail } from "@/mail/send";
import { newUnit, reportFor, SAFE } from "./homes";
import { html } from "./html";
import { MANAGER, signInAs, VENDOR } from "./users";

vi.mock("@/browser/refresh", () => ({ Refresh: () => null }));

const ONE: User = { ...VENDOR, id: "staff:mail-one" };
const NAMES = ["Mail one", "Mail two"];
const EMERGENCY = { safety: { ...SAFE, fire_or_electrical: true } };

afterAll(() => db().$client.end());
afterEach(() => {
  vi.restoreAllMocks();
});
// Only this file has electricians in Alabama. Others would be asked as well.
beforeEach(async () => {
  signInAs(MANAGER);
  const ours = db().select({ id: vendors.id }).from(vendors).where(inArray(vendors.name, NAMES));
  const asked = db().select({ id: dispatchOffers.dispatchId }).from(dispatchOffers).where(inArray(dispatchOffers.vendorId, ours));
  await db().delete(dispatches).where(inArray(dispatches.id, asked));
  await db().delete(vendors).where(inArray(vendors.name, NAMES));
  const base = { jurisdiction: "US-AL" as const, trades: ["electrical" as const] };
  await db().insert(vendors).values([
    { ...base, id: "e1111111-1111-4111-8111-111111111111", name: NAMES[0], email: "one@jobs.example" },
    { ...base, id: "e2222222-2222-4222-8222-222222222222", name: NAMES[1], email: "two@jobs.example" },
  ]);
  await db().insert(memberships).values({ userId: ONE.id, vendorId: "e1111111-1111-4111-8111-111111111111" });
});

// A ticket whose first company was just asked
async function asked(change = {}) {
  const unitId = await newUnit("US-AL");
  await db().update(properties).set({ email: "office@test.example" }).where(eq(properties.id, sql`(select property_id from ${units} where id = ${unitId})`));
  const { ticketId } = await submitReport(reportFor(unitId, { category: "electrical", description: "The outlet is loose, call 205-555-0100", ...change }));
  const { id } = await requestDispatch(ticketId, randomUUID(), MANAGER.id);
  while (await workOnce(ticketId));
  return { ticketId, id, unitId };
}
const rowsOf = (id: string) => db().select().from(mails).where(eq(mails.dispatchId, id)).orderBy(mails.createdAt);
const box = () => {
  const sent: Mail[] = [];
  return { sent, send: async (mail: Mail) => void sent.push(mail) };
};
const failing = (error: unknown) => async () => {
  throw error;
};
const BUSY = Object.assign(new Error("451 one@jobs.example is busy"), { code: "ECONNECTION", responseCode: 451 });
// Instead of waiting
const past = sql`now() - interval '1 second'`;
const due = (id: string) =>
  db().update(mails).set({ runAt: past, leaseUntil: sql`case when lease_until is null then null else ${past} end` }).where(and(eq(mails.dispatchId, id), eq(mails.status, "waiting")));
async function noAnswer({ id, ticketId }: { id: string; ticketId: string }) {
  await db().update(dispatchOffers).set({ expiresAt: past }).where(and(eq(dispatchOffers.dispatchId, id), sql`${dispatchOffers.answer} is null`));
  await db().update(dispatches).set({ runAt: past }).where(eq(dispatches.id, id));
  while (await workOnce(ticketId));
}
const all = async (id: string, send: (mail: Mail) => Promise<void>) => {
  while (await mailOnce(id, send));
};
const quiet = () => [vi.spyOn(console, "warn").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {})];

describe("who gets mail", () => {
  test("each company when it is asked, and the office when nobody is left", async () => {
    const run = await asked();
    const { sent, send } = box();
    await all(run.id, send);
    expect(sent).toMatchObject([{ to: "one@jobs.example", subject: "New job: electrical, urgent, at Test" }]);
    await noAnswer(run);
    await all(run.id, send);
    await noAnswer(run);
    await all(run.id, send);
    expect(sent.map(({ to }) => to)).toEqual(["one@jobs.example", "two@jobs.example", "office@test.example"]);
    expect(sent[2].text).toContain(`/tickets/${run.ticketId}`);
    expect((await rowsOf(run.id)).map(({ status }) => status)).toEqual(["sent", "sent", "sent"]);
    // The words of the tenant stay behind the sign-in.
    expect(JSON.stringify(sent)).not.toMatch(/outlet|555-0100/);
  });

  test("a company that has less time now is told again", async () => {
    const run = await asked();
    const { sent, send } = box();
    await all(run.id, send);
    await submitReport(reportFor(run.unitId, { category: "electrical", ...EMERGENCY }));
    await all(run.id, send);
    expect(sent.map(({ to, subject }) => [to, subject])).toEqual([
      ["one@jobs.example", "New job: electrical, urgent, at Test"],
      ["one@jobs.example", "New job: electrical, emergency, at Test"],
    ]);
    expect(sent[0].id).not.toBe(sent[1].id);
    expect(sent[0].text).not.toBe(sent[1].text);
  });

  test("a change that is rolled back takes its mail with it, and the same mail is written down once", async () => {
    const { id } = await asked();
    const mail = { kind: "no_company" as const, dispatchId: id, key: `test:${id}` };
    await expect(
      db().transaction(async (tx) => {
        await writeDown(tx, mail);
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(await rowsOf(id)).toHaveLength(1);
    for (let i = 0; i < 2; i++) await db().transaction((tx) => writeDown(tx, mail));
    expect(await rowsOf(id)).toHaveLength(2);
  });
});

describe("what is too late is not sent", () => {
  test("an offer that was answered, and one whose time is over", async () => {
    const run = await asked();
    const { sent, send } = box();
    await answerOffer(ONE, (await offersFor(ONE))[0].id, false);
    await all(run.id, send);
    expect(sent).toEqual([]);
    while (await workOnce(run.ticketId));
    await db().update(dispatchOffers).set({ expiresAt: past }).where(eq(dispatchOffers.dispatchId, run.id)); // the worker has not noticed yet
    await all(run.id, send);
    expect(sent).toEqual([]);
    expect((await rowsOf(run.id)).map(({ status }) => status)).toEqual(["dropped", "dropped"]);
  });

  test.each(["closed", "searched again"])("a call for help when the ticket was %s", async (what) => {
    const run = await asked();
    await noAnswer(run);
    await noAnswer(run);
    if (what === "closed") await closeTicket(run.ticketId, "resolved");
    else await requestDispatch(run.ticketId, randomUUID(), MANAGER.id);
    const { sent, send } = box();
    await all(run.id, send);
    expect(sent).toEqual([]);
  });
});

describe("when it cannot be sent", () => {
  test("it is tried again later, and then it is dead and the manager can see it", async () => {
    const [warn, error] = quiet();
    const run = await asked();
    vi.spyOn(Math, "random").mockReturnValue(0.9);
    for (let i = 1; i <= MAIL_ATTEMPTS; i++) {
      expect(await mailOnce(run.id, failing(BUSY))).toBe(true);
      const [row] = await rowsOf(run.id);
      expect(row).toMatchObject({ status: i < MAIL_ATTEMPTS ? "waiting" : "dead", attempts: i, leaseId: null, lastError: "ECONNECTION 451" });
      if (i === 4) expect(row.runAt.getTime() - Date.now()).toBeLessThan(16_500);
      expect(await mailOnce(run.id, box().send)).toBe(false); // not yet
      await due(run.id);
    }
    expect(await mailOnce(run.id, box().send)).toBe(false);
    expect(JSON.stringify([warn.mock.calls, error.mock.calls])).not.toContain("one@jobs.example");
    const log = await db().select().from(dispatchLog).where(eq(dispatchLog.dispatchId, run.id));
    expect(log.at(-1)).toMatchObject({ what: "mail_failed", detail: "offer" });
    const page = await html(await TicketPage({ params: Promise.resolve({ ticketId: run.ticketId }), searchParams: Promise.resolve({}) }));
    expect(page).toContain("Mail could not be sent: to the company");
  });

  test("an address that is refused or missing is not tried again, and one mail does not hold up the others", async () => {
    quiet();
    const run = await asked();
    await mailOnce(run.id, failing(new MailRefusedError("refused with 550")));
    expect((await rowsOf(run.id))[0]).toMatchObject({ status: "dead", attempts: 1, lastError: "refused with 550" });

    await db().update(vendors).set({ email: null }).where(eq(vendors.name, NAMES[1]));
    await noAnswer(run);
    const { sent, send } = box();
    await all(run.id, send);
    expect((await rowsOf(run.id))[1]).toMatchObject({ status: "dead", lastError: "no address" });
    expect(sent).toEqual([]);
    await noAnswer(run);
    await all(run.id, send);
    expect(sent.map(({ to }) => to)).toEqual(["office@test.example"]);
  });

  test("a person sends dead mail again after the cause is fixed, to the address of today and with the same id", async () => {
    quiet();
    const run = await asked();
    await mailOnce(run.id, failing(new MailRefusedError("refused with 550")));
    const [{ id }] = await rowsOf(run.id);
    await db().update(vendors).set({ email: "new@jobs.example" }).where(eq(vendors.name, NAMES[0]));
    expect(await retryDeadMails(randomUUID())).toBe(0);
    expect(await retryDeadMails(id)).toBe(1);
    expect(await retryDeadMails(id)).toBe(0);
    const { sent, send } = box();
    await all(run.id, send);
    expect(sent).toMatchObject([{ id, to: "new@jobs.example" }]);
    expect((await rowsOf(run.id))[0]).toMatchObject({ status: "sent", attempts: 1 });
  });

  test("what is too late by then is dropped", async () => {
    quiet();
    const run = await asked();
    await mailOnce(run.id, failing(new MailRefusedError("refused with 550")));
    await noAnswer(run);
    const [first] = await rowsOf(run.id);
    await retryDeadMails(first.id);
    const { sent, send } = box();
    await all(run.id, send);
    expect(sent.map(({ to }) => to)).toEqual(["two@jobs.example"]);
    expect((await rowsOf(run.id))[0].status).toBe("dropped");
  });
});

describe("once, as far as that is possible", () => {
  test("ten workers send it once", async () => {
    const run = await asked();
    const { sent, send } = box();
    await Promise.all(Array.from({ length: 10 }, () => mailOnce(run.id, send)));
    expect(sent).toHaveLength(1);
  });

  test("a worker that dies after sending: it goes out again, with the same id", async () => {
    const run = await asked();
    const dead = await claimMail(60_000, run.id); // it sent the mail, and then the process ended
    const { sent, send } = box();
    await all(run.id, send);
    expect(sent).toEqual([]); // its lease is not over
    await due(run.id);
    await all(run.id, send);
    expect(sent.map(({ id }) => id)).toEqual([dead!.id]);
    // It was only slow, and now it comes back.
    await finishMail(dead!, "dead", "late");
    await retryMail(dead!, 0, "late");
    expect(await rowsOf(run.id)).toMatchObject([{ status: "sent", lastError: null }]);
    expect((await db().select().from(dispatchLog).where(eq(dispatchLog.dispatchId, run.id))).map(({ what }) => what)).not.toContain("mail_failed");
  });

  test("a mail that ends every worker is not tried for ever", async () => {
    quiet();
    const run = await asked();
    for (let i = 1; i <= MAIL_ATTEMPTS; i++) {
      expect(await claimMail(60_000, run.id)).toMatchObject({ attempts: i });
      await due(run.id);
    }
    const { sent, send } = box();
    await all(run.id, send);
    expect(sent).toEqual([]);
    expect((await rowsOf(run.id))[0]).toMatchObject({ status: "dead", lastError: "the worker stopped" });
  });
});

describe("an emergency without a search", () => {
  const without = async (change = {}) => {
    const { ticketId } = await submitReport(reportFor(await newUnit("US-AL"), { category: "electrical", ...EMERGENCY, ...change }));
    await db().delete(dispatches).where(eq(dispatches.ticketId, ticketId));
    return ticketId;
  };
  const runs = (ticketId: string) => db().$count(dispatches, eq(dispatches.ticketId, ticketId));

  test("gets one, also when two workers look", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ticketId = await without();
    const found = await Promise.all([startMissing(ticketId), startMissing(ticketId)]);
    expect(found.filter(Boolean)).toHaveLength(1);
    expect(await startMissing(ticketId)).toBe(false);
    expect(await runs(ticketId)).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("but not when it is closed, not an emergency, or was searched for already", async () => {
    const closed = await without();
    await closeTicket(closed, "resolved");
    expect(await startMissing(closed)).toBe(false);
    expect(await startMissing(await without({ safety: SAFE, description: "The outlet is loose" }))).toBe(false);
    const run = await asked(EMERGENCY);
    await noAnswer(run);
    await noAnswer(run);
    expect(await startMissing(run.ticketId)).toBe(false);
  });
});

test("a ticket says when it is late, and only while it is open", async () => {
  const { ticketId } = await asked();
  const page = async () => html(await TicketPage({ params: Promise.resolve({ ticketId }), searchParams: Promise.resolve({}) }));
  expect(await page()).not.toContain("overdue");
  await db().execute(sql`update ticket_deadlines set due_at = ${past} where ticket_id = ${ticketId}`);
  expect(await page()).toContain("overdue");
  await closeTicket(ticketId, "resolved");
  expect(await db().$count(tickets, eq(tickets.id, ticketId))).toBe(1);
  expect(await page()).not.toContain("overdue");
});
