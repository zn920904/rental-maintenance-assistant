import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as model from "@/ai/model";
import { GET as listOffers } from "@/app/api/offers/route";
import { PUT as answerRoute } from "@/app/api/offers/[offerId]/answer/route";
import { POST as startRoute } from "@/app/api/tickets/[ticketId]/dispatches/route";
import { GET as statusRoute } from "@/app/api/tickets/[ticketId]/dispatches/[dispatchId]/route";
import { GET as briefRoute } from "@/app/api/tickets/[ticketId]/brief/route";
import { answerAction } from "@/app/offers/actions";
import HomePage from "@/app/page";
import { dispatchAction } from "@/app/tickets/[ticketId]/actions";
import TicketPage from "@/app/tickets/[ticketId]/page";
import type { User } from "@/auth/identity";
import { db } from "@/db/client";
import * as rows from "@/db/dispatches";
import { dispatches, dispatchOffers, memberships, vendors, visits } from "@/db/schema";
import * as ticketRows from "@/db/tickets";
import { confirmVisit, holdVisit, visitOptions } from "@/db/visits";
import { workOnce } from "@/dispatch/worker";
import type { Category, Jurisdiction } from "@/domain/types";
import { awsError, fakeBedrock } from "../unit/fake-bedrock";
import { newUnit, reportFor, SAFE } from "./homes";
import { html } from "./html";
import { MANAGER, signInAs, STRANGER, TENANT, VENDOR } from "./users";

vi.mock("@/browser/refresh", () => ({ Refresh: ({ seconds }: { seconds: number }) => `[again in ${seconds}]` }));
const { closeTicket, getTicket, submitReport } = ticketRows;

const FIRST: User = { ...VENDOR, id: "staff:first" };
const SECOND: User = { ...VENDOR, id: "staff:second" };

afterAll(() => db().$client.end());
afterEach(() => {
  vi.restoreAllMocks();
});
// Only this file has locksmiths in Alabama. Others would be asked as well.
beforeEach(async () => {
  signInAs(MANAGER);
  const ours = db().select({ id: vendors.id }).from(vendors).where(inArray(vendors.name, ["First", "Second", "Elsewhere"]));
  await db().delete(dispatches).where(inArray(dispatches.vendorId, ours));
  await db().delete(dispatches).where(inArray(dispatches.id, db().select({ id: dispatchOffers.dispatchId }).from(dispatchOffers).where(inArray(dispatchOffers.vendorId, ours))));
  await db().delete(visits).where(inArray(visits.vendorId, ours));
  await db().delete(vendors).where(inArray(vendors.id, ours));
  await newVendor("Second", SECOND, "f2222222-2222-4222-8222-222222222222");
  await newVendor("First", FIRST, "f1111111-1111-4111-8111-111111111111");
  await newVendor("Elsewhere", VENDOR, "f0000000-0000-4000-8000-000000000000", ["lock"], "US-CA");
});

async function newVendor(name: string, user: User, id: string, trades: Category[] = ["lock"], jurisdiction: Jurisdiction = "US-AL") {
  await db().insert(vendors).values({ id, name, jurisdiction, trades });
  await db().insert(memberships).values({ userId: user.id, vendorId: id }).onConflictDoNothing();
}

const newTicket = async (change = {}) =>
  (await submitReport(reportFor(await newUnit("US-AL"), { category: "lock", description: "The key sticks, call 205-555-0100", ...change }))).ticketId;
const EMERGENCY = { safety: { ...SAFE, door_not_locking: true } };

const json = (method: string, body?: unknown) =>
  new Request("http://test.local/api", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const read = async (res: Response) => {
  const body = await res.json();
  return { ...body, http: res.status, code: body.type?.split(":").pop(), headers: Object.fromEntries(res.headers) };
};
const as = async <T>(user: User | null, call: () => Promise<T>) => {
  signInAs(user);
  const result = await call();
  signInAs(MANAGER);
  return result;
};
const start = async (ticketId: string, clientRequestId: string = randomUUID()) =>
  read(await startRoute(json("POST", { clientRequestId }), { params: Promise.resolve({ ticketId }) }));
const status = async (ticketId: string, dispatchId: string) =>
  read(await statusRoute(json("GET"), { params: Promise.resolve({ ticketId, dispatchId }) }));
const offers = (user: User) => as(user, async () => (await read(await listOffers(json("GET"), {}))).offers);
const answer = (user: User, offerId: string, accept: unknown) =>
  as(user, async () => read(await answerRoute(json("PUT", { accept }), { params: Promise.resolve({ offerId }) })));
const work = async (ticketId: string) => {
  let steps = 0;
  while (steps < 20 && (await workOnce(ticketId))) steps++;
  return steps;
};
const runOf = async (ticketId: string) => (await db().select().from(dispatches).where(eq(dispatches.ticketId, ticketId)))[0];
const runs = (ticketId: string) => db().$count(dispatches, eq(dispatches.ticketId, ticketId));
const historyOf = async (ticketId: string) => (await rows.findDispatch(ticketId))!.history.map(({ what }) => what);
// Instead of waiting: everything that this run waits for is over.
async function timePasses(ticketId: string) {
  const { id } = await runOf(ticketId);
  const past = sql`now() - interval '1 second'`;
  await db().update(dispatchOffers).set({ expiresAt: past }).where(and(eq(dispatchOffers.dispatchId, id), isNull(dispatchOffers.answer)));
  await db().update(dispatches).set({ runAt: past, leaseUntil: sql`case when ${dispatches.leaseUntil} is null then null else ${past} end` }).where(eq(dispatches.id, id));
}
const minutesLeft = async (ticketId: string) => {
  const { id } = await runOf(ticketId);
  const [offer] = await db().select().from(dispatchOffers).where(and(eq(dispatchOffers.dispatchId, id), isNull(dispatchOffers.answer)));
  return Math.round((offer.expiresAt.getTime() - Date.now()) / 60_000);
};
const quiet = () => [vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];
const brokenModel = (type: string, code: number) => {
  const fake = fakeBedrock(() => awsError(code, type));
  vi.spyOn(model, "getChatModel").mockResolvedValue(fake.chat);
  return fake;
};

describe("the request", () => {
  test("is answered at once, and the address says how far it is", async () => {
    const chat = vi.spyOn(model, "getChatModel");
    const ticketId = await newTicket();
    const started = await start(ticketId);
    expect(started).toMatchObject({ http: 202, status: "working", headers: { location: `/api/tickets/${ticketId}/dispatches/${started.id}`, "retry-after": "2" } });
    expect(chat).not.toHaveBeenCalled();

    expect(await status(ticketId, started.id)).toMatchObject({ http: 200, status: "working", headers: { "retry-after": "2" } });
    expect(await work(ticketId)).toBe(2);
    expect(await status(ticketId, started.id)).toMatchObject({ status: "waiting", vendor: null, headers: { "retry-after": "30" } });
    const [offer] = await offers(FIRST);
    await answer(FIRST, offer.id, true);
    const done = await status(ticketId, started.id);
    expect(done).toMatchObject({ status: "accepted", vendor: "First" });
    expect(done.headers).not.toHaveProperty("retry-after");
    expect(done.history.map((h: { what: string }) => h.what)).toEqual(["started", "summarized", "offered", "accepted"]);
  });

  test("the same click again is the same run, also after it has ended", async () => {
    const ticketId = await newTicket();
    const click = randomUUID();
    const all = await Promise.all(Array.from({ length: 10 }, () => start(ticketId, click)));
    expect(new Set(all.map(({ id }) => id)).size).toBe(1);
    expect(await runs(ticketId)).toBe(1);
    // The letter case of an id means nothing.
    expect((await start(ticketId, click.toUpperCase())).id).toBe(all[0].id);
    await closeTicket(ticketId, "cancelled");
    expect(await start(ticketId, click)).toMatchObject({ http: 202, id: all[0].id, status: "stopped" });
    expect(await start(ticketId)).toMatchObject({ http: 409, code: "ticket_closed" });
  });

  test("two managers at the same moment start one search", async () => {
    const ticketId = await newTicket();
    const both = await Promise.all([start(ticketId), start(ticketId)]);
    expect(both[0].id).toBe(both[1].id);
    await work(ticketId);
    await answer(FIRST, (await offers(FIRST))[0].id, true);
    // Nor is the job given away a second time.
    expect(await start(ticketId)).toMatchObject({ id: both[0].id, status: "accepted" });
    expect(await runs(ticketId)).toBe(1);
  });

  test("after a search that found nobody, a new click searches again, and the old one does not", async () => {
    const ticketId = await newTicket({ category: "gas" });
    const click = randomUUID();
    const { id } = await start(ticketId, click);
    await work(ticketId);
    expect(await status(ticketId, id)).toMatchObject({ status: "nobody" });
    const second = await start(ticketId);
    expect(second).toMatchObject({ status: "working" });
    expect(second.id).not.toBe(id);
    expect((await start(ticketId, click)).id).toBe(id);
  });

  test("bad requests", async () => {
    const ticketId = await newTicket();
    expect(await start(ticketId, "again")).toMatchObject({ http: 422 });
    const { id } = await start(ticketId);
    expect(await status(await newTicket(), id)).toMatchObject({ http: 404, detail: "dispatch not found" });
    signInAs(TENANT);
    expect(await start(ticketId)).toMatchObject({ http: 403 });
    expect(await status(ticketId, id)).toMatchObject({ http: 403 });
  });
});

describe("companies are asked one after another", () => {
  test("no, then too late, then nobody is left", async () => {
    const ticketId = await newTicket();
    const { id } = await start(ticketId);
    await work(ticketId);
    const [first] = await offers(FIRST);
    expect(await offers(SECOND)).toEqual([]);
    expect(await minutesLeft(ticketId)).toBe(120);
    expect(await answer(FIRST, first.id, false)).toMatchObject({ http: 200, answer: "declined", ticketId: null });
    expect(await offers(FIRST)).toEqual([]);

    await work(ticketId);
    const [second] = await offers(SECOND);
    expect(await work(ticketId)).toBe(0); // it is not time yet
    await timePasses(ticketId);
    expect(await offers(SECOND)).toEqual([]); // also before the worker has noticed
    expect(await answer(SECOND, second.id, true)).toMatchObject({ http: 409, code: "offer_closed" });
    await work(ticketId);
    const run = await status(ticketId, id);
    expect(run.history.map((h: { what: string; detail: string | null }) => [h.what, h.detail])).toEqual([
      ["started", null], ["summarized", null], ["offered", "First"], ["declined", "First"], ["offered", "Second"], ["expired", null], ["nobody", null],
    ]);
    expect(run.status).toBe("nobody");
    expect((await getTicket(ticketId)).events.at(-1)).toMatchObject({ type: "vendor_not_found" });
    expect(await answer(SECOND, second.id, true)).toMatchObject({ http: 409, code: "offer_closed" });
  });

  test("whoever has fewer open jobs is asked first", async () => {
    const busy = await newTicket();
    await start(busy);
    await work(busy);
    await answer(FIRST, (await offers(FIRST))[0].id, true);
    const next = await newTicket();
    await start(next);
    await work(next);
    expect(await offers(SECOND)).toHaveLength(1);
    // A finished job does not count.
    await closeTicket(busy, "resolved");
    const last = await newTicket();
    await start(last);
    await work(last);
    expect(await offers(FIRST)).toHaveLength(1);
  });

  test("an offer says what the job is, but not whose", async () => {
    const ticketId = await newTicket();
    await start(ticketId);
    await work(ticketId);
    const [offer] = await offers(FIRST);
    expect(offer).toMatchObject({ category: "lock", severity: "urgent", property: "Test", summary: { summary: expect.stringContaining("The key sticks") } });
    expect(JSON.stringify(offer)).not.toMatch(/555-0100/);
    expect(JSON.stringify(offer)).not.toContain(ticketId);
    expect(offer).not.toHaveProperty("unit");
    const brief = () => briefRoute(json("GET"), { params: Promise.resolve({ ticketId }) });
    expect((await as(FIRST, brief)).status).toBe(404);
    expect(await answer(FIRST, offer.id, true)).toMatchObject({ answer: "accepted", ticketId });
    expect((await as(FIRST, brief)).status).toBe(200);
    expect((await as(SECOND, brief)).status).toBe(404);
    // One job does not open the others.
    const other = { params: Promise.resolve({ ticketId: await newTicket() }) };
    expect((await as(FIRST, () => briefRoute(json("GET"), other))).status).toBe(404);
    await closeTicket(ticketId, "resolved");
    expect((await as(FIRST, brief)).status).toBe(404);
  });

  test("only the company that was asked can answer, and only with yes or no", async () => {
    const ticketId = await newTicket();
    await start(ticketId);
    await work(ticketId);
    const [offer] = await offers(FIRST);
    for (const user of [SECOND, VENDOR, STRANGER, MANAGER, { ...FIRST, role: null }, { ...FIRST, role: "tenant" as const }]) {
      expect(await answer(user, offer.id, true)).toMatchObject({ http: 404, detail: "offer not found" });
      expect(await offers(user)).toEqual([]);
    }
    expect(await answer(FIRST, offer.id, "yes")).toMatchObject({ http: 422 });
    expect(await answer(FIRST, randomUUID(), true)).toMatchObject({ http: 404 });
  });
});

describe("at the same moment", () => {
  test("yes and no from two people of one company: one answer counts, and the same one can be repeated", async () => {
    const ticketId = await newTicket();
    await start(ticketId);
    await work(ticketId);
    const [offer] = await offers(FIRST);
    signInAs(FIRST);
    const put = (accept: boolean) => answerRoute(json("PUT", { accept }), { params: Promise.resolve({ offerId: offer.id }) });
    const results = await Promise.all([put(true), put(false), put(true), put(false)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 409, 409]);
    const answers = (await historyOf(ticketId)).filter((what) => what === "accepted" || what === "declined");
    expect(answers).toHaveLength(1);
  });

  test("ten workers take a step once", async () => {
    const ticketId = await newTicket();
    await start(ticketId);
    const took = await Promise.all(Array.from({ length: 10 }, () => workOnce(ticketId)));
    expect(took.filter(Boolean).length).toBeLessThanOrEqual(2);
    await work(ticketId);
    expect(await historyOf(ticketId)).toEqual(["started", "summarized", "offered"]);
  });

  test("closing the ticket, saying yes and the end of the time do not wait for each other for ever", async () => {
    for (let round = 0; round < 5; round++) {
      const ticketId = await newTicket();
      await start(ticketId);
      await work(ticketId);
      const [offer] = await offers(FIRST);
      await db().update(dispatches).set({ runAt: sql`now()` }).where(eq(dispatches.ticketId, ticketId));
      signInAs(FIRST);
      const [yes] = await Promise.all([
        answerRoute(json("PUT", { accept: true }), { params: Promise.resolve({ offerId: offer.id }) }),
        closeTicket(ticketId, "resolved"),
        workOnce(ticketId),
      ]);
      signInAs(MANAGER);
      const { outcome, vendorId } = await runOf(ticketId);
      expect([200, 409]).toContain(yes.status);
      expect(outcome).toBe(yes.status === 200 ? "accepted" : "stopped");
      expect(vendorId === null).toBe(yes.status === 409);
      await closeTicket(ticketId, "resolved");
    }
  });
});

describe("a worker that stops or is slow", () => {
  test("its step is taken by another one when the lease is over", async () => {
    const ticketId = await newTicket();
    await start(ticketId);
    const dead = await rows.claimDispatch(30_000, ticketId);
    expect(dead).toMatchObject({ step: "summarize", attempts: 1 });
    expect(await workOnce(ticketId)).toBe(false);
    await timePasses(ticketId);
    await work(ticketId);
    // The first one was only slow, and now it wants to go on.
    await rows.saveSummary(dead!, null, "late");
    await rows.retryLater(dead!, 0, "late");
    await rows.giveUp(dead!, "late");
    expect(await historyOf(ticketId)).toEqual(["started", "summarized", "offered"]);
    expect(await runOf(ticketId)).toMatchObject({ step: "wait", outcome: null, summary: { headline: expect.any(String) } });
  });

  test("a yes counts, although a worker is just ending the offer", async () => {
    const ticketId = await newTicket();
    await start(ticketId);
    await work(ticketId);
    const [offer] = await offers(FIRST);
    await db().update(dispatches).set({ runAt: sql`now()` }).where(eq(dispatches.ticketId, ticketId));
    const slow = await rows.claimDispatch(30_000, ticketId);
    await answer(FIRST, offer.id, true);
    await rows.expireOffer(slow!);
    expect(await runOf(ticketId)).toMatchObject({ outcome: "accepted" });
  });

  test("a step that ends every worker is not tried for ever", async () => {
    const [error] = quiet();
    const ticketId = await newTicket();
    const { id } = await start(ticketId);
    for (let i = 0; i < 5; i++) {
      expect(await rows.claimDispatch(30_000, ticketId)).toMatchObject({ attempts: i + 1 });
      await timePasses(ticketId);
    }
    await work(ticketId);
    expect(await status(ticketId, id)).toMatchObject({ status: "failed" });
    expect((await getTicket(ticketId)).events.at(-1)).toMatchObject({ type: "vendor_not_found" });
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe("the model", () => {
  test("is asked again when it is busy, and the job is offered without a summary in the end", async () => {
    quiet();
    const { sent } = brokenModel("ThrottlingException", 429);
    const ticketId = await newTicket();
    await start(ticketId);
    expect(await workOnce(ticketId)).toBe(true);
    const { runAt, attempts, leaseId } = await runOf(ticketId);
    expect({ attempts, leaseId }).toEqual({ attempts: 1, leaseId: null });
    expect(runAt.getTime() - Date.now()).toBeLessThan(2_100);
    for (let i = 0; i < 6; i++) {
      await timePasses(ticketId);
      await workOnce(ticketId);
      if ((await runOf(ticketId)).step === "offer") break;
    }
    expect(await historyOf(ticketId)).toEqual(["started", "retry", "retry", "retry", "summary_skipped"]);
    expect(sent.length).toBeGreaterThanOrEqual(4);
    await work(ticketId);
    expect((await offers(FIRST))[0]).toMatchObject({ category: "lock", summary: null });
  });

  test("is not asked again when that cannot help", async () => {
    quiet();
    brokenModel("AccessDeniedException", 403);
    const ticketId = await newTicket();
    await start(ticketId);
    await work(ticketId);
    expect(await historyOf(ticketId)).toEqual(["started", "summary_skipped", "offered"]);
  });

  test("does not hold up an emergency", async () => {
    quiet();
    brokenModel("ThrottlingException", 429);
    const ticketId = await newTicket(EMERGENCY);
    await work(ticketId);
    expect(await historyOf(ticketId)).toEqual(["started", "summary_skipped", "offered"]);
  });

  test("a bug of ours is tried again, then a person has to help, and the log has no words of the tenant", async () => {
    const [error] = quiet();
    vi.spyOn(ticketRows, "getTicket").mockRejectedValue(new TypeError("205-555-0100 is undefined"));
    const ticketId = await newTicket();
    const { id } = await start(ticketId);
    for (let i = 0; i < 5; i++) {
      await workOnce(ticketId);
      await timePasses(ticketId);
    }
    expect(await workOnce(ticketId)).toBe(false);
    const run = await status(ticketId, id);
    expect(run).toMatchObject({ status: "failed" });
    expect(run.history.map((h: { what: string }) => h.what)).toEqual(["started", "retry", "retry", "retry", "retry", "failed"]);
    expect(JSON.stringify([run, error.mock.calls])).not.toContain("555-0100");
  });
});

describe("an emergency", () => {
  test("starts the search together with its ticket, and leaves ten minutes for an answer", async () => {
    const ticketId = await newTicket(EMERGENCY);
    expect(await runOf(ticketId)).toMatchObject({ startedBy: null, step: "summarize" });
    await work(ticketId);
    expect(await minutesLeft(ticketId)).toBe(10);
    expect(await runs(await newTicket())).toBe(0); // everything else waits for a manager
  });

  test("shortens an offer that was made while it was not one", async () => {
    const unitId = await newUnit("US-AL");
    const { ticketId } = await submitReport(reportFor(unitId, { category: "lock", description: "The key sticks" }));
    await start(ticketId);
    await work(ticketId);
    expect(await minutesLeft(ticketId)).toBe(120);
    await submitReport(reportFor(unitId, { category: "lock", ...EMERGENCY }));
    expect(await minutesLeft(ticketId)).toBe(10);
    const { runAt } = await runOf(ticketId);
    expect(Math.round((runAt.getTime() - Date.now()) / 60_000)).toBe(10);
    expect(await runs(ticketId)).toBe(1);
    // It is not made longer again.
    await db().update(dispatchOffers).set({ expiresAt: sql`now() + interval '3 minutes'` }).where(eq(dispatchOffers.dispatchId, (await runOf(ticketId)).id));
    await db().transaction((tx) => rows.startForEmergency(tx, ticketId));
    expect(await minutesLeft(ticketId)).toBe(3);
  });

  test("reported again asks again after nobody was found, and changes nothing while somebody is asked", async () => {
    const unitId = await newUnit("US-AL");
    const report = () => submitReport(reportFor(unitId, { category: "lock", ...EMERGENCY }));
    const { ticketId } = await report();
    await work(ticketId);
    await report();
    expect(await historyOf(ticketId)).toEqual(["started", "summarized", "offered"]);
    for (let i = 0; i < 2; i++) {
      await timePasses(ticketId);
      await work(ticketId);
    }
    expect(await runOf(ticketId)).toMatchObject({ outcome: "nobody" });
    await report();
    expect(await runs(ticketId)).toBe(2);
    expect((await rows.findDispatch(ticketId))?.status).toBe("working");
  });

  test("does not wait for the next try of a summary", async () => {
    quiet();
    brokenModel("ThrottlingException", 429);
    const unitId = await newUnit("US-AL");
    const { ticketId } = await submitReport(reportFor(unitId, { category: "lock", description: "The key sticks" }));
    await start(ticketId);
    await workOnce(ticketId);
    await db().update(dispatches).set({ runAt: sql`now() + interval '1 minute'` }).where(eq(dispatches.ticketId, ticketId));
    await submitReport(reportFor(unitId, { category: "lock", ...EMERGENCY }));
    await work(ticketId);
    expect(await offers(FIRST)).toHaveLength(1);
  });

  test("starts a search if there was none, and leaves the job with a company that has it", async () => {
    const unitId = await newUnit("US-AL");
    const { ticketId } = await submitReport(reportFor(unitId, { category: "lock", description: "The key sticks" }));
    await submitReport(reportFor(unitId, { category: "lock", ...EMERGENCY }));
    expect(await runs(ticketId)).toBe(1);

    const other = await newUnit("US-AL");
    const taken = (await submitReport(reportFor(other, { category: "lock", description: "The key sticks" }))).ticketId;
    await start(taken);
    await work(taken);
    await answer(FIRST, (await offers(FIRST))[0].id, true);
    await submitReport(reportFor(other, { category: "lock", ...EMERGENCY }));
    expect(await runs(taken)).toBe(1);
    expect(await runOf(taken)).toMatchObject({ outcome: "accepted" });
  });
});

describe("what ends a search", () => {
  test("closing the ticket takes the offer back", async () => {
    const ticketId = await newTicket();
    const { id } = await start(ticketId);
    await work(ticketId);
    const [offer] = await offers(FIRST);
    await closeTicket(ticketId, "resolved");
    expect(await offers(FIRST)).toEqual([]);
    expect(await answer(FIRST, offer.id, true)).toMatchObject({ http: 409, code: "offer_closed" });
    await timePasses(ticketId);
    expect(await work(ticketId)).toBe(0);
    const run = await status(ticketId, id);
    expect(run).toMatchObject({ status: "stopped" });
    expect(run.history.at(-1)).toMatchObject({ what: "stopped", detail: "ticket closed" });
    // Nobody has to look for a company now.
    expect((await getTicket(ticketId)).events.map((e) => e.type)).not.toContain("vendor_not_found");
  });

  test("a visit that the tenant books, and then there is nothing to search for", async () => {
    const ticketId = await newTicket();
    await start(ticketId);
    await work(ticketId);
    const { windows } = await visitOptions(ticketId);
    await confirmVisit(ticketId, (await holdVisit(ticketId, windows[0].startsAt)).id);
    expect(await runOf(ticketId)).toMatchObject({ outcome: "stopped" });
    expect(await start(ticketId)).toMatchObject({ http: 409, code: "already_booked" });
  });
});

test("the tenant can book only the company that took the job", async () => {
  const ticketId = await newTicket();
  const { windows } = await visitOptions(ticketId);
  await start(ticketId);
  await work(ticketId);
  await answer(FIRST, (await offers(FIRST))[0].id, false);
  await work(ticketId);
  // Held with the first company, while the second one says yes
  const early = await holdVisit(ticketId, windows[0].startsAt);
  await answer(SECOND, (await offers(SECOND))[0].id, true);
  await expect(confirmVisit(ticketId, early.id)).rejects.toThrow("not held any more");
  const { id } = await holdVisit(ticketId, windows[0].startsAt);
  await confirmVisit(ticketId, id);
  const [visit] = await db().select().from(visits).where(eq(visits.id, id));
  expect(visit.vendorId).toMatch(/^f2222222/);
  expect(await runOf(ticketId)).toMatchObject({ outcome: "accepted" });

  // While the second company is busy at that time, the first one does not help.
  const other = await newTicket();
  await db().insert(dispatches).values({ ticketId: other, requestId: randomUUID(), outcome: "accepted", vendorId: visit.vendorId, endedAt: new Date() });
  expect((await visitOptions(other)).windows[0].free).toBe(false);
});

describe("the pages", () => {
  const none = Promise.resolve({});
  const page = (user: User, ticketId: string) => as(user, async () => html(await TicketPage({ params: Promise.resolve({ ticketId }), searchParams: none })));
  const home = (user: User, search = {}) => as(user, async () => html(await HomePage({ params: none, searchParams: Promise.resolve(search) })));
  const formWith = (values: Record<string, string>) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(values)) form.set(name, value);
    return form;
  };
  const goesTo = (path: string) => ({ digest: expect.stringContaining(`;${path};`) });

  test("a manager starts the search, a company accepts, and everybody sees it", async () => {
    const ticketId = await newTicket();
    const before = await page(MANAGER, ticketId);
    expect(before).toContain("Find a company");
    expect(await page(TENANT, ticketId)).not.toContain("Repair company");
    const clientRequestId = /name="clientRequestId" value="([^"]+)"/.exec(before)![1];
    const click = () => dispatchAction(formWith({ ticketId, clientRequestId }));
    await expect(click()).rejects.toMatchObject(goesTo(`/tickets/${ticketId}`));
    await expect(click()).rejects.toMatchObject(goesTo(`/tickets/${ticketId}`));
    expect(await runs(ticketId)).toBe(1);
    await work(ticketId);
    expect(await page(MANAGER, ticketId)).not.toContain("Find a company");
    expect(await page(MANAGER, ticketId)).toContain("Asked: First");
    const seen = await page(TENANT, ticketId);
    expect(seen).toContain("We are asking repair companies.");
    expect(seen).not.toContain("First"); // who was asked and said no is not for tenants

    const [{ id: offerId }] = await offers(FIRST);
    const start = await home(FIRST);
    expect(start).toContain("The key sticks");
    expect(start).not.toContain("unit 1");
    await expect(as(FIRST, () => answerAction(formWith({ offerId })))).rejects.toThrow("no answer");
    await expect(as(FIRST, () => answerAction(formWith({ offerId, answer: "accept" })))).rejects.toMatchObject(goesTo("/"));
    expect(await home(FIRST)).toContain("Test, unit 1");
    expect(await home(SECOND)).not.toContain("unit 1");
    for (const user of [TENANT, MANAGER]) expect(await page(user, ticketId)).toContain("First took the job.");
    await expect(as(FIRST, () => answerAction(formWith({ offerId, answer: "decline" })))).rejects.toMatchObject(goesTo("/?offer=ended"));
    expect(await home(FIRST, { offer: "ended" })).toContain("That offer has ended");
  });

  test("a page that is open learns about a new search, until a company has the job", async () => {
    const ticketId = await newTicket();
    expect(await page(TENANT, ticketId)).toContain("[again in 15]");
    await start(ticketId);
    expect(await page(TENANT, ticketId)).toContain("[again in 5]");
    await work(ticketId);
    for (let i = 0; i < 2; i++) {
      await timePasses(ticketId);
      await work(ticketId);
    }
    for (const user of [TENANT, MANAGER]) expect(await page(user, ticketId)).toContain("[again in 15]");
    await start(ticketId);
    await work(ticketId);
    await answer(FIRST, (await offers(FIRST))[0].id, true);
    expect(await page(TENANT, ticketId)).not.toContain("[again");

    const closed = await newTicket();
    await closeTicket(closed, "resolved");
    expect(await page(TENANT, closed)).not.toContain("[again");
  });

  test("nobody but a manager of the property can start it", async () => {
    const ticketId = await newTicket();
    for (const user of [TENANT, STRANGER, FIRST, { ...MANAGER, id: "staff:other" }]) {
      signInAs(user);
      await expect(dispatchAction(formWith({ ticketId, clientRequestId: randomUUID() }))).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    }
    signInAs(MANAGER);
    await closeTicket(ticketId, "resolved");
    await expect(dispatchAction(formWith({ ticketId, clientRequestId: randomUUID() }))).rejects.toMatchObject(goesTo(`/tickets/${ticketId}`));
    expect(await runs(ticketId)).toBe(0);
  });

  test("a manager is told when a person has to help", async () => {
    const own: User = { id: `staff:${randomUUID()}`, name: "Dee", role: "manager" };
    const unitId = await newUnit("US-AL");
    const property = (await db().query.units.findFirst({ where: (u, { eq }) => eq(u.id, unitId) }))!.propertyId;
    await db().insert(memberships).values({ userId: own.id, propertyId: property });
    // No worker is running.
    const { ticketId } = await submitReport(reportFor(unitId, { category: "lock", ...EMERGENCY }));
    expect(await home(own)).not.toContain("no company found");
    await db().update(dispatches).set({ runAt: sql`now() - interval '3 minutes'` }).where(eq(dispatches.ticketId, ticketId));
    expect(await home(own)).toContain("no company found");
    expect(await page(own, ticketId)).toContain("Please call one yourself.");
    expect(await page(TENANT, ticketId)).toContain("please call the property office");

    await work(ticketId);
    expect(await home(own)).not.toContain("no company found");
    for (let i = 0; i < 2; i++) {
      await timePasses(ticketId);
      await work(ticketId);
    }
    expect(await home(own)).toContain("no company found");
    const alone = await page(own, ticketId);
    expect(alone).toContain("Please call one yourself.");
    expect(alone).toContain("Search again");
  });
});
