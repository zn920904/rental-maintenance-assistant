import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { GET as getBrief } from "@/app/api/tickets/[ticketId]/brief/route";
import { GET as getPhotos } from "@/app/api/tickets/[ticketId]/photos/route";
import { GET as getTicketRoute, PATCH } from "@/app/api/tickets/[ticketId]/route";
import { GET as getCalendar } from "@/app/api/tickets/[ticketId]/visit/calendar/route";
import { PUT as holdRoute } from "@/app/api/tickets/[ticketId]/visit/hold/route";
import { GET as getVisit, POST as confirmRoute } from "@/app/api/tickets/[ticketId]/visit/route";
import { POST as sendReport } from "@/app/api/reports/route";
import SignInPage from "@/app/sign-in/page";
import type { User } from "@/auth/identity";
import { homesOf } from "@/db/access";
import { db } from "@/db/client";
import { conversations, memberships, tickets, vendors, visits } from "@/db/schema";
import { submitReport } from "@/db/tickets";
import { announcePhoto, completePhoto, createWith, readStored, show, startConversation, takeTurn } from "./conversations";
import { newUnit, reportFor, SAFE } from "./homes";
import { MANAGER, ROOMMATE, signInAs, STRANGER, TENANT, VENDOR } from "./users";

afterAll(() => db().$client.end());

const NOBODY_YET: User = { id: "staff:new", name: "Nia", role: null };
const join = (user: User, unitId: string) => db().insert(memberships).values({ userId: user.id, unitId });
const send = (body: unknown) =>
  sendReport(new Request("http://test.local", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), {});
const as = async (user: User | null, call: () => Promise<Response>) => {
  signInAs(user);
  return (await call()).status;
};

// Every method of every route. A new route without a check fails here.
describe("without a sign-in", () => {
  const OPEN = /^(health|status|auth|dev-idp|uploads)\//; // uploads have signed links
  const files = readdirSync("src/app/api", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("route.ts") && !OPEN.test(f));

  test("the list of routes is not empty", () => expect(files.length).toBeGreaterThan(12));

  test.each(files)("%s answers 401", async (file) => {
    signInAs(null);
    const methods = (await import(resolve("src/app/api", file))) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
    const params = Promise.resolve({ conversationId: randomUUID(), photoId: randomUUID(), ticketId: randomUUID(), offerId: randomUUID() });
    const statuses = await Promise.all(
      ["GET", "POST", "PUT", "PATCH", "DELETE"].map(async (method) => (await methods[method](new Request("http://test.local", { method }), { params })).status),
    );
    expect(statuses).toContain(401);
    expect(statuses.filter((status) => status !== 401 && status !== 405)).toEqual([]);
  });
});

// Every route about one ticket or one conversation, with real ids of somebody else. A new route that
// only asks for a sign-in fails here.
describe("the door of a stranger", () => {
  const files = readdirSync("src/app/api", { recursive: true, encoding: "utf8" }).filter((f) => /\[(ticket|conversation)Id\].*route\.ts$/.test(f));
  test("the list of routes is not empty", () => expect(files.length).toBeGreaterThan(11));

  test.each(files)("%s answers 404", async (file) => {
    const unitId = await newUnit();
    const conversationId = await startConversation(unitId);
    const { ticketId } = await submitReport(reportFor(unitId, { conversationId }));
    const [thing] = /ticket|conversation/.exec(file)!;
    const methods = (await import(resolve("src/app/api", file))) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
    const params = Promise.resolve({ conversationId, photoId: randomUUID(), ticketId });
    for (const user of [STRANGER, VENDOR, NOBODY_YET, { ...MANAGER, id: "staff:other" }]) {
      signInAs(user);
      const answers = await Promise.all(
        ["GET", "POST", "PUT", "PATCH", "DELETE"].map(async (method) => (await methods[method](new Request("http://test.local", { method }), { params })).json()),
      );
      const details = answers.filter(({ status }) => status !== 405).map(({ status, detail }) => `${status} ${detail}`);
      expect(new Set(details)).toEqual(new Set([`404 ${thing} not found`]));
    }
  });
});

test("the sign-in page sends somebody who is signed in on their way", async () => {
  const searchParams = Promise.resolve({ callbackUrl: "/report/1" });
  await expect(SignInPage({ params: Promise.resolve({}), searchParams })).rejects.toMatchObject({ digest: expect.stringContaining(";/report/1;") });
});

describe("a conversation", () => {
  test("belongs to the person who started it", async () => {
    const unitId = await newUnit();
    await join(ROOMMATE, unitId);
    const id = await startConversation(unitId);
    const calls = [
      () => show(id),
      () => takeTurn(id, "The tap drips"),
      () => takeTurn(id, "The tap drips", { stream: true }),
      () => announcePhoto(id, { type: "image/png", bytes: 10, width: 1, height: 1 }),
      () => completePhoto(id, randomUUID()),
      () => readStored(id, randomUUID()),
    ];
    for (const user of [ROOMMATE, STRANGER, MANAGER, VENDOR, NOBODY_YET]) {
      for (const call of calls) expect(await as(user, call)).toBe(404);
    }
    expect(await as(TENANT, () => show(id))).toBe(200);
    expect(await as(TENANT, calls[3])).toBe(201);
  });

  test("from before there was a sign-in belongs to nobody", async () => {
    const id = await startConversation();
    await db().update(conversations).set({ userId: null }).where(eq(conversations.id, id));
    expect((await show(id)).status).toBe(404);
  });

  test("is closed to a tenant who moved out, from the next request on", async () => {
    const unitId = await newUnit();
    const id = await startConversation(unitId);
    await db().delete(memberships).where(and(eq(memberships.unitId, unitId), eq(memberships.userId, TENANT.id)));
    expect((await show(id)).status).toBe(404);
  });
});

describe("a home", () => {
  test("only its tenants can report for it", async () => {
    const unitId = await newUnit();
    for (const user of [STRANGER, MANAGER, VENDOR, NOBODY_YET]) {
      expect(await as(user, () => createWith({ unitId, safety: SAFE }))).toBe(404);
      expect(await as(user, () => send(reportFor(unitId)))).toBe(404);
    }
    await join(ROOMMATE, unitId);
    expect(await as(ROOMMATE, () => send(reportFor(unitId)))).toBe(201);
    expect((await homesOf(ROOMMATE)).map((home) => home.unitId)).toContain(unitId);
    expect((await homesOf(STRANGER)).map((home) => home.unitId)).not.toContain(unitId);
  });

  test("a membership of a manager is not one of a tenant, and the other way round", async () => {
    const unitId = await newUnit();
    // The same person in the table, but signed in with another role
    expect(await as({ ...TENANT, role: "manager" }, () => createWith({ unitId, safety: SAFE }))).toBe(404);
    const { ticketId } = await submitReport(reportFor(unitId));
    const ctx = { params: Promise.resolve({ ticketId }) };
    expect(await as({ ...MANAGER, role: "tenant" }, () => getTicketRoute(new Request("http://test.local"), ctx))).toBe(404);
  });

  test("a report cannot take over the conversation or the id of a roommate", async () => {
    const unitId = await newUnit();
    await join(ROOMMATE, unitId);
    const conversationId = await startConversation(unitId);
    const mine = reportFor(unitId);
    expect(await as(TENANT, () => send(mine))).toBe(201);
    expect(await as(ROOMMATE, () => send({ ...reportFor(unitId), sameAs: "none", conversationId }))).toBe(404);
    expect(await as(ROOMMATE, () => send(mine))).toBe(422);
  });
});

describe("a ticket", () => {
  async function newTicket() {
    const unitId = await newUnit();
    await join(ROOMMATE, unitId);
    const { ticketId } = await submitReport(reportFor(unitId, { description: "Ada's words" }));
    await submitReport(reportFor(unitId, { userId: ROOMMATE.id, description: "Cleo's words", sameAs: ticketId }));
    return ticketId;
  }
  const call = (method: (req: Request, ctx: { params: Promise<{ ticketId: string }> }) => Promise<Response>, ticketId: string, body?: unknown) => () =>
    method(
      new Request("http://test.local", body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      { params: Promise.resolve({ ticketId }) },
    );

  test("who may do what", async () => {
    const id = await newTicket();
    const [vendor] = await db().insert(vendors).values({ name: "Access", jurisdiction: "US-CA", trades: ["gas"] }).returning();
    await db().insert(memberships).values({ userId: VENDOR.id, vendorId: vendor.id });
    const actions = {
      read: call(getTicketRoute, id),
      times: call(getVisit, id),
      hold: call(holdRoute, id, { startsAt: "2020-01-01T00:00:00Z" }), // 409: allowed, but not on offer
      book: call(confirmRoute, id, { holdId: randomUUID() }), // 409: allowed, but not held
      calendar: call(getCalendar, id),
      photos: call(getPhotos, id),
      brief: call(getBrief, id),
      close: call(PATCH, id, { status: "open" }), // 422: allowed, but not a valid status
    };
    const table = async (user: User) => Object.fromEntries(await Promise.all(Object.entries(actions).map(async ([name, run]) => {
      signInAs(user);
      return [name, (await run()).status];
    })));
    const nothing = { read: 404, times: 404, hold: 404, book: 404, calendar: 404, photos: 404, brief: 404, close: 404 };
    for (const user of [STRANGER, VENDOR, NOBODY_YET, { ...MANAGER, id: "staff:other" }]) expect(await table(user)).toEqual(nothing);

    const window = { startsAt: new Date("2027-01-04T16:00:00Z"), endsAt: new Date("2027-01-04T20:00:00Z"), vendorId: vendor.id, ticketId: id };
    await db().insert(visits).values({ ...window, expiresAt: new Date(Date.now() + 60_000) });
    expect(await table(VENDOR)).toEqual(nothing); // held is not booked
    // Who knows the ticket hears "not allowed", and everybody else "not found".
    const visitor = { read: 403, times: 403, hold: 403, book: 403, calendar: 403, photos: 200, brief: 200, close: 403 };
    const household = { read: 200, times: 200, hold: 409, book: 409, calendar: 404, photos: 403, brief: 403, close: 403 };
    expect(await table(TENANT)).toEqual(household);
    expect(await table(MANAGER)).toEqual({ ...household, photos: 200, brief: 200, close: 422 });

    await db().update(visits).set({ status: "booked", expiresAt: null }).where(eq(visits.ticketId, id));
    expect(await table(VENDOR)).toEqual(visitor);
    // One job does not open the others.
    const other = await newTicket();
    signInAs(VENDOR);
    expect((await call(getPhotos, other)()).status).toBe(404);
    expect((await table(ROOMMATE)).calendar).toBe(200);
    // A finished job is closed for the company too, although the visit stays as history.
    await db().update(tickets).set({ status: "resolved", closedAt: new Date() }).where(eq(tickets.id, id));
    expect(await table(VENDOR)).toEqual(nothing);
  });

  test("tenants read their own words, a manager reads all, and nobody reads ids of people", async () => {
    const id = await newTicket();
    const textsFor = async (user: User) => {
      signInAs(user);
      const body = await (await call(getTicketRoute, id)()).json();
      expect(JSON.stringify(body)).not.toContain("tenants:");
      return body.reports.map((r: { description: string; mine: boolean }) => [r.description, r.mine]);
    };
    expect(await textsFor(TENANT)).toEqual([["Ada's words", true]]);
    expect(await textsFor(ROOMMATE)).toEqual([["Cleo's words", true]]);
    expect(await textsFor(MANAGER)).toEqual([["Ada's words", false], ["Cleo's words", false]]);
  });

  test("joining the ticket of a roommate does not show what they wrote", async () => {
    const unitId = await newUnit();
    await join(ROOMMATE, unitId);
    const { ticketId } = await submitReport(reportFor(unitId, { description: "Ada's words" }));
    signInAs(ROOMMATE);
    const text = await (await send(reportFor(unitId, { sameAs: ticketId, description: "Cleo's words" }))).text();
    expect(text).toContain("Cleo's words");
    expect(text).not.toContain("Ada's words");
  });
});
