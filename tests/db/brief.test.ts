import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET } from "@/app/api/tickets/[ticketId]/brief/route";
import * as config from "@/config/env";
import { briefStore } from "@/db/briefs";
import { db } from "@/db/client";
import { ticketBriefs } from "@/db/schema";
import { submitReport } from "@/db/tickets";
import { newUnit, reportFor } from "./homes";

const settings = config.env();
beforeEach(() => {
  vi.spyOn(config, "env").mockReturnValue({ ...settings, STAFF_PREVIEW: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db().$client.end());

const brief = (ticketId: string, query = "?audience=vendor") =>
  GET(new Request(`http://test.local/api/tickets/${ticketId}/brief${query}`), {
    params: Promise.resolve({ ticketId }),
  });
const newTicket = async (description = "Tap drips, call 205-555-0100") =>
  submitReport(reportFor(await newUnit(), { description }));

test("writes a brief, stores it once and reuses it", async () => {
  const { ticketId } = await newTicket();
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

test("403 without the preview setting, before the ticket is looked up", async () => {
  vi.spyOn(config, "env").mockReturnValue({ ...settings, STAFF_PREVIEW: false });
  expect((await brief(randomUUID(), "?audience=manager")).status).toBe(403);
});

test("422 for a missing or unknown audience, 404 for an unknown ticket", async () => {
  const { ticketId } = await newTicket();
  expect((await brief(ticketId, "")).status).toBe(422);
  expect((await brief(ticketId, "?audience=tenant")).status).toBe(422);
  expect((await brief(randomUUID())).status).toBe(404);
});
