import { randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db } from "@/db/client";
import { tickets } from "@/db/schema";
import { closeTicket, getTicket, submitReport } from "@/db/tickets";
import {
  NotFoundError,
  PossibleDuplicateError,
  RequestIdReusedError,
  TicketClosedError,
} from "@/domain/errors";
import { newUnit, reportFor, SAFE } from "./homes";

afterAll(() => db().$client.end());

const START = new Date("2026-01-10T12:00:00Z");
const hours = (n: number) => new Date(START.getTime() + n * 3_600_000);
const FLOOD = { ...SAFE, flooding: true };

async function ticketCount(unitId: string) {
  const [row] = await db().select({ n: count() }).from(tickets).where(eq(tickets.unitId, unitId));
  return row.n;
}
const outcomes = (results: PromiseSettledResult<unknown>[]) => ({
  stored: results.filter((r) => r.status === "fulfilled").length,
  asked: results.filter((r) => r.status === "rejected" && r.reason instanceof PossibleDuplicateError).length,
});

describe("a first report", () => {
  test("opens a ticket with the deadlines of the home's state", async () => {
    const { ticketId } = await submitReport(reportFor(await newUnit("US-AL")), START);
    const ticket = await getTicket(ticketId);
    expect(ticket).toMatchObject({ status: "open", severity: "routine", category: "plumbing" });
    expect(ticket.events.map((e) => e.type)).toEqual(["opened"]);
    expect(ticket.deadlines).toMatchObject([
      { kind: "respond", basis: "policy", dueAt: hours(48) },
      { kind: "complete", basis: "statute", dueAt: hours(14 * 24), verified: false },
    ]);
  });

  test("needs an existing unit", async () => {
    await expect(submitReport(reportFor(randomUUID()))).rejects.toThrow(NotFoundError);
  });
});

describe("the same request sent again", () => {
  test("twenty copies in parallel store one report and one ticket", async () => {
    const unitId = await newUnit();
    const report = reportFor(unitId);
    const results = await Promise.all(Array.from({ length: 20 }, () => submitReport(report)));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.reportId)).size).toBe(1);
    expect(await ticketCount(unitId)).toBe(1);
    expect((await getTicket(results[0].ticketId)).reports).toHaveLength(1);
  });

  test("still returns the first result after the ticket was closed", async () => {
    const report = reportFor(await newUnit());
    const first = await submitReport(report);
    await closeTicket(first.ticketId, "resolved");
    expect(await submitReport(report)).toEqual({ ...first, created: false });
  });

  test("an id cannot be reused for another report", async () => {
    const report = reportFor(await newUnit());
    await submitReport(report);
    const changed = { ...report, safety: FLOOD };
    await expect(submitReport(changed)).rejects.toThrow(RequestIdReusedError);
  });
});

describe("the same problem reported by someone else", () => {
  test("asks first and stores nothing", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId));
    const error = await submitReport(reportFor(unitId)).catch((err) => err);
    expect(error).toBeInstanceOf(PossibleDuplicateError);
    expect(error.openTickets).toMatchObject([{ id: ticketId }]);
    expect((await getTicket(ticketId)).reports).toHaveLength(1);
  });

  test("two roommates at the same moment cannot open two tickets", async () => {
    // Repeated, because a race does not show up every time.
    for (let round = 0; round < 10; round++) {
      const unitId = await newUnit();
      const results = await Promise.allSettled([
        submitReport(reportFor(unitId)),
        submitReport(reportFor(unitId)),
      ]);
      expect(outcomes(results)).toEqual({ stored: 1, asked: 1 });
      expect(await ticketCount(unitId)).toBe(1);
    }
  });

  test("joins the ticket when the tenant says it is the same problem", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId));
    const second = await submitReport(reportFor(unitId, { sameAs: ticketId }));
    expect(second).toMatchObject({ ticketId, created: true });
    const ticket = await getTicket(ticketId);
    expect(ticket.reports).toHaveLength(2);
    expect(ticket.events.map((e) => e.type)).toEqual(["opened", "reported_again"]);
  });

  test("opens a second ticket when the tenant says it is another problem", async () => {
    const unitId = await newUnit();
    await submitReport(reportFor(unitId));
    await submitReport(reportFor(unitId, { sameAs: "none" }));
    expect(await ticketCount(unitId)).toBe(2);
  });

  test("other categories, other units and closed tickets are not duplicates", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId));
    await submitReport(reportFor(unitId, { category: "appliance" }));
    await submitReport(reportFor(await newUnit()));
    await closeTicket(ticketId, "resolved");
    await submitReport(reportFor(unitId));
    expect(await ticketCount(unitId)).toBe(3);
  });

  test("cannot join a ticket of another unit or a closed ticket", async () => {
    const unitId = await newUnit();
    const other = await submitReport(reportFor(await newUnit()));
    await expect(submitReport(reportFor(unitId, { sameAs: other.ticketId }))).rejects.toThrow(NotFoundError);
    const own = await submitReport(reportFor(unitId));
    await closeTicket(own.ticketId, "resolved");
    await expect(submitReport(reportFor(unitId, { sameAs: own.ticketId }))).rejects.toThrow(TicketClosedError);
  });
});

describe("an emergency", () => {
  test("is never held back by an open ticket: it joins and raises the severity", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId), START);
    const later = hours(10);
    const second = await submitReport(reportFor(unitId, { safety: FLOOD }), later);
    expect(second.ticketId).toBe(ticketId);

    const ticket = await getTicket(ticketId);
    expect(ticket).toMatchObject({ severity: "emergency", triggers: ["flooding"] });
    expect(ticket.deadlines.map((d) => d.dueAt)).toEqual([hours(11), hours(34)]);
    expect(ticket.events.at(-1)).toMatchObject({ type: "severity_raised", detail: "routine -> emergency" });
    expect(await ticketCount(unitId)).toBe(1);
  });

  test("two parallel emergencies share one ticket", async () => {
    const unitId = await newUnit();
    const send = () => submitReport(reportFor(unitId, { safety: FLOOD }));
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.ticketId).toBe(b.ticketId);
    expect(await ticketCount(unitId)).toBe(1);
  });

  test("a calmer report lowers nothing and moves no deadline", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId, { safety: FLOOD }), START);
    const before = await getTicket(ticketId);
    await submitReport(reportFor(unitId, { sameAs: ticketId }), hours(1));
    const after = await getTicket(ticketId);
    expect(after).toMatchObject({ severity: "emergency", triggers: ["flooding"] });
    expect(after.deadlines).toEqual(before.deadlines);
  });

  test("raising the severity never postpones a deadline", async () => {
    const unitId = await newUnit();
    const { ticketId } = await submitReport(reportFor(unitId), START);
    // One hour before the first response is due, a one hour promise must not add time.
    await submitReport(reportFor(unitId, { safety: FLOOD }), hours(47.5));
    const respond = (await getTicket(ticketId)).deadlines.find((d) => d.kind === "respond");
    expect(respond?.dueAt).toEqual(hours(48));
  });
});

describe("closing a ticket", () => {
  test("five parallel requests close it once", async () => {
    const { ticketId } = await submitReport(reportFor(await newUnit()));
    await Promise.all(Array.from({ length: 5 }, () => closeTicket(ticketId, "resolved")));
    const { events, status, closedAt } = await getTicket(ticketId);
    expect(status).toBe("resolved");
    expect(closedAt).not.toBeNull();
    expect(events.filter((e) => e.type === "closed")).toHaveLength(1);
  });

  test("a closed ticket keeps its status", async () => {
    const { ticketId } = await submitReport(reportFor(await newUnit()));
    await closeTicket(ticketId, "resolved");
    await expect(closeTicket(ticketId, "cancelled")).rejects.toThrow(TicketClosedError);
    expect((await getTicket(ticketId)).status).toBe("resolved");
  });
});
