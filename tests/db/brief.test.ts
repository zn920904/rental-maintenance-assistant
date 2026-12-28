import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "@/app/api/tickets/[ticketId]/brief/route";
import { briefStore } from "@/db/briefs";
import { db } from "@/db/client";
import { memberships, ticketBriefs, vendors, visits } from "@/db/schema";
import { submitReport } from "@/db/tickets";
import { newUnit, reportFor } from "./homes";
import { MANAGER, signInAs, TENANT, VENDOR } from "./users";

beforeEach(async () => {
  signInAs(MANAGER);
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db().$client.end());

const brief = (ticketId: string, query = "") =>
  GET(new Request(`http://test.local/api/tickets/${ticketId}/brief${query}`), {
    params: Promise.resolve({ ticketId }),
  });
const newTicket = async (description = "Tap drips, call 205-555-0100") =>
  submitReport(reportFor(await newUnit(), { description }));

// A vendor sees a ticket from the moment a visit is booked with them.
async function bookVendor(ticketId: string) {
  const [vendor] = await db().insert(vendors).values({ name: "Vic & Co", jurisdiction: "US-CA", trades: ["gas"] }).returning();
  await db().insert(memberships).values({ userId: VENDOR.id, vendorId: vendor.id });
  const at = { startsAt: new Date("2027-01-04T16:00:00Z"), endsAt: new Date("2027-01-04T20:00:00Z") };
  await db().insert(visits).values({ vendorId: vendor.id, ticketId, status: "booked", ...at });
}

test("writes a brief, stores it once and reuses it", async () => {
  const { ticketId } = await newTicket();
  await bookVendor(ticketId);
  signInAs(VENDOR);
  const first = await (await brief(ticketId)).json();
  expect(first).toMatchObject({ audience: "vendor", reused: false, brief: { openQuestions: [] } });
  expect(await (await brief(ticketId)).json()).toEqual({ ...first, reused: true });
  await Promise.all([brief(ticketId), brief(ticketId)]);
  const rows = await db().select().from(ticketBriefs).where(eq(ticketBriefs.ticketId, ticketId));
  expect(rows).toHaveLength(1);
  expect(JSON.stringify([first, rows])).not.toContain("555-0100");
});

test("two first requests at the same moment both succeed and store one brief", async () => {
  const { ticketId } = await newTicket();
  // Neither request finds a stored brief, as if they had arrived together.
  vi.spyOn(briefStore, "find").mockResolvedValue(undefined);
  const both = [await brief(ticketId), await brief(ticketId)];
  expect(both.map((r) => r.status)).toEqual([200, 200]);
  expect(await db().$count(ticketBriefs, eq(ticketBriefs.ticketId, ticketId))).toBe(1);
});

test("the account decides which brief it is", async () => {
  const { ticketId } = await newTicket();
  expect((await (await brief(ticketId, "?audience=vendor")).json()).audience).toBe("manager");
  signInAs(TENANT);
  expect((await brief(ticketId)).status).toBe(403); // they know the ticket, but a brief is for staff
  signInAs(MANAGER);
  expect((await brief(randomUUID())).status).toBe(404);
});
