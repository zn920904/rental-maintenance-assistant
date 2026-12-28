import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { GET, POST } from "@/app/api/tickets/[ticketId]/visit/route";
import { GET as calendar } from "@/app/api/tickets/[ticketId]/visit/calendar/route";
import { PUT } from "@/app/api/tickets/[ticketId]/visit/hold/route";
import { db } from "@/db/client";
import { tickets, vendors, visits } from "@/db/schema";
import { closeTicket, getTicket, submitReport } from "@/db/tickets";
import { confirmVisit, holdVisit, visitOptions } from "@/db/visits";
import type { Category } from "@/domain/types";
import { newUnit, reportFor, SAFE } from "./homes";

afterAll(() => db().$client.end());

// Vendors work in a whole state, so a vendor of one test would be free in the next one.
beforeEach(async () => {
  const ours = db().select({ id: vendors.id }).from(vendors).where(eq(vendors.name, "Test vendor"));
  await db().delete(visits).where(inArray(visits.vendorId, ours));
  await db().delete(vendors).where(eq(vendors.name, "Test vendor"));
  await newVendor();
});

const newVendor = (trades: Category[] = ["plumbing"], jurisdiction: "US-CA" | "US-AL" = "US-CA") =>
  db().insert(vendors).values({ name: "Test vendor", jurisdiction, trades });
const newTicket = async (change = {}) => (await submitReport(reportFor(await newUnit(), change))).ticketId;

const ctx = (ticketId: string) => ({ params: Promise.resolve({ ticketId }) });
const request = (method: string, body?: unknown) =>
  new Request("http://test.local/api", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const read = async (res: Response) => {
  const body = await res.json();
  return { ...body, status: res.status, code: body.type?.split(":").pop() };
};
const load = async (id: string) => read(await GET(request("GET"), ctx(id)));
const hold = async (id: string, startsAt: string) => read(await PUT(request("PUT", { startsAt }), ctx(id)));
const confirm = async (id: string, holdId: string) => read(await POST(request("POST", { holdId }), ctx(id)));
const expire = () => db().update(visits).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(visits.status, "held"));
const rows = (ticketId: string) => db().select().from(visits).where(eq(visits.ticketId, ticketId));
const starts = async (id: string): Promise<string[]> => (await load(id)).windows.map((w: { startsAt: string }) => w.startsAt);

describe("a visit", () => {
  test("from the times to the booking, and into the calendar", async () => {
    const id = await newTicket();
    const { windows } = await load(id);
    // One less in the evening, when the next morning is too close
    expect([9, 10]).toContain(windows.length);
    expect(windows[0]).toMatchObject({ free: true, afterDeadline: false });
    const held = await hold(id, windows[0].startsAt);
    expect(held).toMatchObject({ status: 200, hold: { startsAt: windows[0].startsAt, endsAt: windows[0].endsAt } });
    const minutes = (Date.parse(held.hold.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(4.5);
    expect(minutes).toBeLessThan(5.5);
    // The tenant's own hold still looks free, and it is named.
    const again = await load(id);
    expect(again).toMatchObject({ visit: null, hold: { id: held.hold.id } });
    expect(again.windows[0].free).toBe(true);

    const booked = await confirm(id, held.hold.id);
    expect(booked).toMatchObject({ status: 201, visit: { id: held.hold.id, startsAt: windows[0].startsAt } });
    expect(await load(id)).toMatchObject({ visit: booked.visit, hold: null, windows: [] });
    expect((await getTicket(id)).events.at(-1)).toMatchObject({ type: "visit_booked", detail: windows[0].startsAt });

    const file = await calendar(request("GET"), ctx(id));
    expect(file.headers.get("content-type")).toContain("text/calendar");
    expect(await file.text()).toContain(`DTSTART:${windows[0].startsAt.replace(/[-:]|\.000/g, "")}`);
  });

  test("bad requests", async () => {
    const id = await newTicket();
    expect(await load(randomUUID())).toMatchObject({ status: 404 });
    expect(await hold(randomUUID(), new Date().toISOString())).toMatchObject({ status: 404 });
    expect(await hold(id, "tomorrow")).toMatchObject({ status: 422 });
    expect(await hold(id, new Date().toISOString())).toMatchObject({ status: 409, code: "window_not_offered" });
    expect(await confirm(id, randomUUID())).toMatchObject({ status: 409, code: "hold_expired" });
    expect((await calendar(request("GET"), ctx(id))).status).toBe(404);
  });

  test("only vendors of the trade and the state are offered", async () => {
    expect(await starts(await newTicket({ category: "electrical" }))).toEqual([]);
    const alabama = await submitReport(reportFor(await newUnit("US-AL")));
    expect(await starts(alabama.ticketId)).toEqual([]);
  });

  test("an emergency and a closed ticket get no windows", async () => {
    expect(await starts(await newTicket({ safety: { ...SAFE, flooding: true } }))).toEqual([]);
    const id = await newTicket();
    const [first] = await starts(id);
    await closeTicket(id, "cancelled");
    expect(await starts(id)).toEqual([]);
    expect(await hold(id, first)).toMatchObject({ status: 409, code: "ticket_closed" });
  });

  test("a time after the repair due date is marked", async () => {
    const now = new Date("2026-07-02T15:00:00Z"); // a Thursday
    await newVendor(["appliance", "heating"]);
    const urgent = await submitReport(reportFor(await newUnit(), { category: "heating", safety: { ...SAFE, no_heat: true } }), now);
    const { windows } = await visitOptions(urgent.ticketId, now);
    // Due on Sunday. Friday is the observed holiday, so every window is late.
    expect(windows.map((w) => w.afterDeadline)).toEqual(Array(10).fill(true));
    const routine = await submitReport(reportFor(await newUnit(), { category: "appliance" }), now);
    expect((await visitOptions(routine.ticketId, now)).windows.map((w) => w.afterDeadline)).toEqual(Array(10).fill(false));
  });

  test("closing the ticket gives the time back and is written down", async () => {
    const [id, other] = [await newTicket(), await newTicket()];
    const [first] = await starts(id);
    await confirm(id, (await hold(id, first)).hold.id);
    expect((await load(other)).windows[0].free).toBe(false);
    await closeTicket(id, "resolved");
    expect((await load(other)).windows[0].free).toBe(true);
    expect((await getTicket(id)).events.map((e) => e.type)).toEqual(expect.arrayContaining(["closed", "visit_cancelled"]));
  });

  test("a visit that has begun stays after the ticket is closed", async () => {
    const id = await newTicket();
    const { startsAt } = (await visitOptions(id)).windows[0];
    await confirmVisit(id, (await holdVisit(id, startsAt)).id);
    await closeTicket(id, "resolved", new Date(startsAt.getTime() + 60_000));
    expect(await rows(id)).toHaveLength(1);
  });
});

describe("holding", () => {
  test("a second vendor makes the same time available twice", async () => {
    await newVendor();
    const ids = [await newTicket(), await newTicket(), await newTicket()];
    const [first] = await starts(ids[0]);
    expect(await hold(ids[0], first)).toMatchObject({ status: 200 });
    expect((await load(ids[2])).windows[0].free).toBe(true);
    expect(await hold(ids[1], first)).toMatchObject({ status: 200 });
    expect((await load(ids[2])).windows[0].free).toBe(false);
    expect(await hold(ids[2], first)).toMatchObject({ status: 409, code: "window_taken" });
  });

  test("holding the same time again extends it and keeps its id", async () => {
    await newVendor();
    const id = await newTicket();
    const [first] = await starts(id);
    const { hold: one } = await hold(id, first);
    const { hold: two } = await hold(id, first);
    expect(two.id).toBe(one.id);
    expect(two.expiresAt > one.expiresAt).toBe(true);
    expect(await rows(id)).toHaveLength(1);
  });

  test("another time gives the first one back, but only after it was won", async () => {
    const [id, other] = [await newTicket(), await newTicket()];
    const [first, second, third] = await starts(id);
    const { hold: mine } = await hold(id, first);
    await hold(other, second);
    expect(await hold(id, second)).toMatchObject({ code: "window_taken" });
    expect((await rows(id)).map((r) => r.id)).toEqual([mine.id]);
    await hold(id, third);
    expect((await rows(id)).map((r) => r.startsAt.toISOString())).toEqual([third]);
  });

  test("an expired hold can be taken by another ticket, and its old id is worth nothing", async () => {
    const [id, other] = [await newTicket(), await newTicket()];
    const [first] = await starts(id);
    const { hold: old } = await hold(id, first);
    await expire();
    expect((await load(other)).windows[0].free).toBe(true);
    expect(await confirm(id, old.id)).toMatchObject({ status: 409, code: "hold_expired" });
    const { hold: taken } = await hold(other, first);
    expect(taken.id).not.toBe(old.id);
    expect(await confirm(id, old.id)).toMatchObject({ code: "hold_expired" });
    expect(await confirm(id, taken.id)).toMatchObject({ code: "hold_expired" }); // of another ticket
    expect(await confirm(other, taken.id)).toMatchObject({ status: 201 });
  });

  test("a time that left the offer while it was held can still be confirmed", async () => {
    const id = await newTicket();
    const now = new Date();
    const { startsAt } = (await visitOptions(id, now)).windows[0];
    const held = await holdVisit(id, startsAt, now);
    const later = new Date(startsAt.getTime() - 60 * 60 * 1000);
    await expect(holdVisit(id, startsAt, later)).rejects.toThrow("not on offer");
    expect((await confirmVisit(id, held.id, later)).created).toBe(true);
  });
});

describe("at the same moment", () => {
  test("ten tickets want one time, and one gets it", async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, () => newTicket()));
    const [first] = await starts(ids[0]);
    const results = await Promise.all(ids.map((id) => hold(id, first)));
    expect(results.map((r) => r.status).sort()).toEqual([200, ...Array(9).fill(409)]);
  });

  test("ten tickets and two vendors give two holds", async () => {
    await newVendor();
    const ids = await Promise.all(Array.from({ length: 10 }, () => newTicket()));
    const [first] = await starts(ids[0]);
    const results = await Promise.all(ids.map((id) => hold(id, first)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
  });

  test("two tickets that swap expired holds do not block each other", async () => {
    const [a, b] = [await newTicket(), await newTicket()];
    const [first, second] = await starts(a);
    for (let round = 0; round < 15; round++) {
      await db().delete(visits).where(inArray(visits.ticketId, [a, b]));
      await hold(a, first);
      await hold(b, second);
      await expire();
      const results = await Promise.all([hold(a, second), hold(b, first)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
    }
  });

  test("one hold confirmed five times is one visit", async () => {
    const id = await newTicket();
    const { hold: held } = await hold(id, (await starts(id))[0]);
    const results = await Promise.all(Array.from({ length: 5 }, () => confirm(id, held.id)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.visit.id)).size).toBe(1);
    expect((await getTicket(id)).events.filter((e) => e.type === "visit_booked")).toHaveLength(1);
  });

  test("two tabs with two times give one visit and leave nothing behind", async () => {
    const id = await newTicket();
    const [first, second] = await starts(id);
    const holds = await Promise.all([hold(id, first), hold(id, second)]);
    expect(await rows(id)).toHaveLength(1); // the later one
    const results = await Promise.all(holds.map((h) => confirm(id, h.hold.id)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await rows(id)).toMatchObject([{ status: "booked" }]);
    expect(await hold(id, first)).toMatchObject({ status: 409, code: "already_booked" });
    expect(await confirm(id, randomUUID())).toMatchObject({ status: 409, code: "already_booked" });
  });

  test("closing the ticket and confirming its visit never leaves a visit for a closed ticket", async () => {
    for (let round = 0; round < 10; round++) {
      const id = await newTicket();
      const { hold: held } = await hold(id, (await starts(id))[0]);
      await Promise.all([confirm(id, held.id), closeTicket(id, "resolved")]);
      expect(await rows(id)).toEqual([]);
      expect((await db().select().from(tickets).where(eq(tickets.id, id)))[0].status).toBe("resolved");
    }
  });
});
