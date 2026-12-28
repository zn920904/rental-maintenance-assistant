import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { DELETE, PUT } from "@/app/api/conversations/[conversationId]/share/route";
import { GET as getTicketRoute } from "@/app/api/tickets/[ticketId]/route";
import ConversationPage from "@/app/conversations/[conversationId]/page";
import HomePage from "@/app/page";
import { shareAction, stopSharingAction } from "@/app/tickets/[ticketId]/actions";
import TicketPage from "@/app/tickets/[ticketId]/page";
import type { User } from "@/auth/identity";
import { db } from "@/db/client";
import { accessLog, conversations, conversationShares, memberships } from "@/db/schema";
import { closeTicket, submitReport } from "@/db/tickets";
import { announcePhoto, completePhoto, readStored, show, startConversation, takeTurn } from "./conversations";
import { newUnit, reportFor } from "./homes";
import { MANAGER, ROOMMATE, signInAs, STRANGER, TENANT, VENDOR } from "./users";

afterAll(() => db().$client.end());
afterEach(() => {
  vi.restoreAllMocks();
});

const WORDS = "The kitchen tap drips";
const OTHER_MANAGER: User = { ...MANAGER, id: "staff:other" };
const DAY = 24 * 60 * 60 * 1000;

const request = (method = "GET") => new Request("http://test.local", { method });
const ctx = (conversationId: string) => ({ params: Promise.resolve({ conversationId }) });
const share = (id: string) => PUT(request("PUT"), ctx(id));
const stop = (id: string) => DELETE(request("DELETE"), ctx(id));
const as = async <T>(user: User | null, call: () => Promise<T>) => {
  signInAs(user);
  return call();
};
const statusAs = async (user: User | null, call: () => Promise<Response>) => (await as(user, call)).status;
const logOf = (id: string) => db().select().from(accessLog).where(eq(accessLog.conversationId, id));

// Ada talked to the assistant and sent her report.
async function reported() {
  const unitId = await newUnit();
  const id = await startConversation(unitId);
  await takeTurn(id, WORDS);
  const { ticketId } = await submitReport(reportFor(unitId, { conversationId: id }));
  return { unitId, id, ticketId };
}

describe("a conversation of a tenant", () => {
  test("is hidden from the manager until its author shares it", async () => {
    const { id } = await reported();
    expect(await statusAs(MANAGER, () => show(id))).toBe(404);
    const res = await as(TENANT, () => share(id));
    expect(res.status).toBe(200);
    const left = Date.parse((await res.json()).sharedUntil) - Date.now();
    expect(left).toBeGreaterThan(3 * DAY - 60_000);
    expect(left).toBeLessThan(3 * DAY + 2 * 60 * 60 * 1000);
    expect(await statusAs(MANAGER, () => show(id))).toBe(200);
  });

  test("a manager who may read it can do nothing else", async () => {
    const { id } = await reported();
    await share(id);
    signInAs(MANAGER);
    const calls = [
      () => takeTurn(id, "I am Ada"),
      () => takeTurn(id, "I am Ada", { stream: true }),
      () => announcePhoto(id, { type: "image/png", bytes: 10, width: 1, height: 1 }),
      () => completePhoto(id, randomUUID()),
      () => readStored(id, randomUUID()),
      () => share(id),
      () => stop(id),
    ];
    for (const call of calls) {
      const res = await call();
      expect([res.status, (await res.json()).type]).toEqual([403, "urn:rental-maintenance:problem:forbidden"]);
    }
    expect(await logOf(id)).toEqual([]); // nothing was read
  });

  test("a manager gets what was said, and nothing internal", async () => {
    const { id } = await reported();
    await share(id);
    const body = await (await as(MANAGER, () => show(id))).json();
    expect(Object.keys(body)).toEqual(["messages"]);
    expect(body.messages[0]).toEqual({ role: "tenant", text: WORDS, createdAt: expect.any(String) });
    expect(body.messages.map((m: object) => Object.keys(m).join())).toEqual(["role,text,createdAt", "role,text,createdAt"]);
  });

  test("nobody else gets anything from it", async () => {
    const { id, unitId } = await reported();
    await db().insert(memberships).values({ userId: ROOMMATE.id, unitId });
    await share(id);
    for (const user of [ROOMMATE, STRANGER, VENDOR, OTHER_MANAGER, { ...MANAGER, role: "vendor" as const }, { ...MANAGER, role: null }]) {
      for (const call of [() => show(id), () => share(id), () => stop(id)]) expect(await statusAs(user, call)).toBe(404);
    }
    expect(await logOf(id)).toEqual([]);
  });

  test("can be shared only after the report, and while the ticket is open", async () => {
    const early = await startConversation();
    expect(await statusAs(TENANT, () => share(early))).toBe(409);
    const { id, ticketId } = await reported();
    await closeTicket(ticketId, "resolved");
    expect(await statusAs(TENANT, () => share(id))).toBe(409);
  });
});

describe("the permission ends", () => {
  const endings: [string, (home: Awaited<ReturnType<typeof reported>>) => Promise<unknown>][] = [
    ["when the author takes it back", ({ id }) => stop(id)],
    ["with its time", ({ id }) => db().update(conversationShares).set({ expiresAt: sql`now()` }).where(eq(conversationShares.conversationId, id))],
    ["when the ticket is closed", ({ ticketId }) => closeTicket(ticketId, "resolved")],
    ["when the author moves out", ({ unitId }) => db().delete(memberships).where(and(eq(memberships.unitId, unitId), eq(memberships.userId, TENANT.id)))],
  ];
  test.each(endings)("%s", async (_name, end) => {
    const home = await reported();
    await db().insert(memberships).values({ userId: ROOMMATE.id, unitId: home.unitId }); // stays
    await share(home.id);
    expect(await statusAs(MANAGER, () => show(home.id))).toBe(200);
    signInAs(TENANT);
    await end(home);
    expect(await statusAs(MANAGER, () => show(home.id))).toBe(404);
    expect(await logOf(home.id)).toHaveLength(1);
  });

  test("sharing again starts the time again", async () => {
    const { id } = await reported();
    await share(id);
    await db().update(conversationShares).set({ expiresAt: sql`now() - interval '1 day'` }).where(eq(conversationShares.conversationId, id));
    expect((await share(id)).status).toBe(200);
    expect(await statusAs(MANAGER, () => show(id))).toBe(200);
  });
});

describe("the log", () => {
  test("has who, what and under which permission, for others only", async () => {
    const { id } = await reported();
    const { sharedUntil } = await (await share(id)).json();
    await show(id); // the author
    await as(MANAGER, () => show(id));
    expect(await logOf(id)).toMatchObject([{ userId: MANAGER.id, action: "conversation:read", conversationId: id, sharedUntil: new Date(sharedUntil) }]);
  });

  test("no line, no words", async () => {
    const { id } = await reported();
    await share(id);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const insert = vi.spyOn(db(), "insert").mockImplementation(() => {
      throw new Error("disk full");
    });
    const res = await as(MANAGER, () => show(id));
    expect(insert).toHaveBeenCalled();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain(WORDS);
  });

  test("outlives the conversation", async () => {
    const id = await startConversation();
    await db().insert(accessLog).values({ userId: MANAGER.id, action: "conversation:read", conversationId: id, sharedUntil: new Date() });
    await db().delete(conversations).where(eq(conversations.id, id));
    expect(await logOf(id)).toHaveLength(1);
  });
});

test("a ticket names only the conversations that somebody may read", async () => {
  const { id, ticketId } = await reported();
  const listFor = async (user: User) => {
    const res = await as(user, () => getTicketRoute(request(), { params: Promise.resolve({ ticketId }) }));
    return (await res.json()).conversations.map((c: { id: string; mine: boolean; sharedUntil: string | null }) => [c.id, c.mine, Boolean(c.sharedUntil)]);
  };
  expect(await listFor(TENANT)).toEqual([[id, true, false]]);
  expect(await listFor(MANAGER)).toEqual([]);
  await as(TENANT, () => share(id));
  expect(await listFor(TENANT)).toEqual([[id, true, true]]);
  expect(await listFor(MANAGER)).toEqual([[id, false, true]]);
  await db().update(conversationShares).set({ expiresAt: sql`now()` }).where(eq(conversationShares.conversationId, id));
  expect(await listFor(TENANT)).toEqual([[id, true, false]]);
  await db().insert(memberships).values({ userId: ROOMMATE.id, unitId: (await db().query.tickets.findFirst({ where: (t, { eq }) => eq(t.id, ticketId) }))!.unitId });
  expect(await listFor(ROOMMATE)).toEqual([]);
});

describe("the pages", () => {
  const none = Promise.resolve({});
  // An async component inside the page is not rendered by renderToStaticMarkup, so it is awaited here.
  async function html(node: unknown): Promise<string> {
    return renderToStaticMarkup((await resolved(node)) as React.ReactElement);
  }
  async function resolved(node: unknown): Promise<unknown> {
    if (Array.isArray(node)) return Promise.all(node.map(resolved));
    if (!node || typeof node !== "object" || !("props" in node)) return node;
    const element = node as React.ReactElement<{ children?: unknown }> & { type: unknown };
    if (typeof element.type === "function" && element.type.constructor.name === "AsyncFunction") {
      return resolved(await (element.type as (props: unknown) => Promise<unknown>)(element.props));
    }
    if (!("children" in element.props)) return element;
    const children = await resolved(element.props.children);
    // Spread, because React wants keys in a list that it did not make itself.
    return createElement(element.type as string, { ...element.props, key: element.key }, ...(Array.isArray(children) ? children : [children]));
  }
  const ticketPage = (ticketId: string) => TicketPage({ params: Promise.resolve({ ticketId }), searchParams: none });
  const conversationPage = (conversationId: string) => ConversationPage({ params: Promise.resolve({ conversationId }), searchParams: none });
  const NOT_FOUND = { digest: expect.stringContaining("404") };
  const formOf = (id: string, ticketId: string) => {
    const form = new FormData();
    form.set("conversationId", id);
    form.set("ticketId", ticketId);
    return form;
  };

  test("the author shares, sees that it was read, and stops", async () => {
    const { id, ticketId } = await reported();
    expect(await html(await ticketPage(ticketId))).toContain("Only you can read it");
    await expect(shareAction(formOf(id, ticketId))).rejects.toMatchObject({ digest: expect.stringContaining(`;/tickets/${ticketId};`) });
    await as(MANAGER, () => conversationPage(id));
    const shared = await as(TENANT, async () => html(await ticketPage(ticketId)));
    expect(shared).toContain("can read all of it until");
    expect(shared).toContain("Managers opened it 1 time, last on");
    expect(shared).not.toContain(MANAGER.id);
    await expect(stopSharingAction(formOf(id, ticketId))).rejects.toMatchObject({ digest: expect.stringContaining(`;/tickets/${ticketId};`) });
    await expect(as(MANAGER, () => conversationPage(id))).rejects.toMatchObject(NOT_FOUND);
  });

  test("a manager reads, without a button and without ids", async () => {
    const { id, ticketId } = await reported();
    expect(await as(MANAGER, async () => html(await ticketPage(ticketId)))).toContain("No conversation is shared with you");
    await as(TENANT, () => share(id));
    const ticket = await as(MANAGER, async () => html(await ticketPage(ticketId)));
    expect(ticket).toContain(`href="/conversations/${id}"`);
    expect(await logOf(id)).toEqual([]); // a link is not a visit
    const page = await html(await conversationPage(id));
    expect(page).toContain(WORDS);
    expect(page).toContain('http-equiv="refresh"');
    expect(page.match(/<button/g)).toHaveLength(1); // sign out
    expect(page).not.toContain(id);
    expect(await logOf(id)).toHaveLength(1);
  });

  test("everybody else finds nothing", async () => {
    const { id, ticketId } = await reported();
    await share(id);
    for (const user of [STRANGER, VENDOR, OTHER_MANAGER]) {
      await expect(as(user, () => ticketPage(ticketId))).rejects.toMatchObject(NOT_FOUND);
      await expect(as(user, () => conversationPage(id))).rejects.toMatchObject(NOT_FOUND);
      await expect(as(user, () => stopSharingAction(formOf(id, ticketId)))).rejects.toMatchObject(NOT_FOUND);
    }
    await expect(as(MANAGER, () => stopSharingAction(formOf(id, ticketId)))).rejects.toMatchObject(NOT_FOUND);
    expect(await statusAs(MANAGER, () => show(id))).toBe(200); // still shared
    await expect(as(null, () => ticketPage(ticketId))).rejects.toMatchObject({ digest: expect.stringContaining("/sign-in?callbackUrl=%2Ftickets%2F") });
  });

  test("a closed repair cannot be shared, and an address of another kind is refused", async () => {
    const { id, ticketId } = await reported();
    await closeTicket(ticketId, "resolved");
    expect(await html(await ticketPage(ticketId))).not.toContain("Let the managers");
    await expect(shareAction(formOf(id, ticketId))).rejects.toMatchObject({ digest: expect.stringContaining(`;/tickets/${ticketId};`) });
    await expect(shareAction(formOf(id, "../sign-in"))).rejects.toMatchObject(NOT_FOUND);
  });

  test("the start page lists open repairs for the people of the home and its managers", async () => {
    const { ticketId, unitId } = await reported();
    const emergency = await submitReport(reportFor(unitId, { category: "gas", safety: { ...reportFor(unitId).safety, gas_smell: true } }));
    const lists = async (user: User) => {
      const page = await as(user, async () => html(await HomePage()));
      return [emergency.ticketId, ticketId].map((id) => page.indexOf(`/tickets/${id}`));
    };
    // The managers and tenants of other tests have more tickets than fit, so a new pair of people.
    const own: User = { id: `tenants:${randomUUID()}`, name: "Dee", role: "tenant" };
    await db().insert(memberships).values({ userId: own.id, unitId });
    const [first, second] = await lists(own);
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first); // the emergency comes first
    expect(await lists(OTHER_MANAGER)).toEqual([-1, -1]);
    await closeTicket(ticketId, "resolved");
    expect((await lists(own))[1]).toBe(-1);
  });
});
