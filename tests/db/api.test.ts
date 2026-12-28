import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, test } from "vitest";
import { POST } from "@/app/api/reports/route";
import { GET as getStatus } from "@/app/api/status/route";
import { GET, PATCH } from "@/app/api/tickets/[ticketId]/route";
import { db } from "@/db/client";
import { newUnit, reportFor, SAFE } from "./homes";
import { MANAGER, signInAs } from "./users";

afterAll(() => db().$client.end());

const json = (method: string, body: unknown) =>
  new Request("http://test.local/api", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const ctx = (ticketId: string) => ({ params: Promise.resolve({ ticketId }) });
const send = (body: unknown) => POST(json("POST", body), {});
const patch = (id: string, status: string) => PATCH(json("PATCH", { status }), ctx(id));
const problem = async (res: Response) => (await res.json()).type.split(":").pop();

describe("POST /api/reports", () => {
  test("201 for a new report, 200 for a retry", async () => {
    const report = reportFor(await newUnit());
    const first = await send(report);
    const body = await first.json();
    expect(first.status).toBe(201);
    expect(first.headers.get("location")).toBe(`/api/tickets/${body.ticket.id}`);
    expect(body.safetyInstructions).toEqual([]);
    const retry = await send(report);
    expect(retry.status).toBe(200);
    expect((await retry.json()).reportId).toBe(body.reportId);
  });

  test("an emergency answers with safety instructions", async () => {
    const res = await send(reportFor(await newUnit(), { safety: { ...SAFE, gas_smell: true } }));
    const { ticket, safetyInstructions } = await res.json();
    expect(ticket.severity).toBe("emergency");
    expect(safetyInstructions[0]).toContain("Leave the home now");
  });

  test("409 lists the open tickets, but not what the other person wrote", async () => {
    const unitId = await newUnit();
    const { ticket } = await (await send(reportFor(unitId, { description: "private words" }))).json();
    const res = await send(reportFor(unitId));
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.type).toMatch(/possible_duplicate$/);
    expect(body.openTickets).toEqual([
      { id: ticket.id, category: "plumbing", openedAt: ticket.openedAt },
    ]);
  });

  test("404 for an unknown unit, 422 for a reused id and for invalid fields", async () => {
    expect((await send(reportFor(randomUUID()))).status).toBe(404);
    const report = reportFor(await newUnit());
    await send(report);
    const reused = await send({ ...report, description: "something else" });
    expect([reused.status, await problem(reused)]).toEqual([422, "request_id_reused"]);
    expect((await send({ ...report, safety: {} })).status).toBe(422);
  });
});

describe("/api/tickets/:id", () => {
  test("GET and PATCH answer 404 for unknown and malformed ids", async () => {
    signInAs(MANAGER);
    for (const id of [randomUUID(), "abc"]) {
      expect((await GET(new Request("http://test.local"), ctx(id))).status).toBe(404);
      expect((await patch(id, "resolved")).status).toBe(404);
    }
  });

  test("PATCH: 200, 200 again, 409 for another status, 422 for reopening", async () => {
    const { ticket } = await (await send(reportFor(await newUnit()))).json();
    signInAs(MANAGER);
    expect((await patch(ticket.id, "resolved")).status).toBe(200);
    expect((await patch(ticket.id, "resolved")).status).toBe(200);
    const other = await patch(ticket.id, "cancelled");
    expect([other.status, await problem(other)]).toEqual([409, "ticket_closed"]);
    expect((await patch(ticket.id, "open")).status).toBe(422);
  });
});

test("GET /api/status reaches the database", async () => {
  expect(await (await getStatus()).json()).toEqual({ status: "ok", database: "ok" });
});
