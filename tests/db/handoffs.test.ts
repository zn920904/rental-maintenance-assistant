import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { POST } from "@/app/api/handoff/route";
import { continueAction } from "@/app/handoff/actions";
import HandoffPage from "@/app/handoff/page";
import * as auth from "@/auth";
import * as config from "@/config/env";
import { db } from "@/db/client";
import { createHandoff, findHandoff, spendHandoff } from "@/db/handoffs";
import { handoffs } from "@/db/schema";
import { hashOf, newToken, pathOf, shortName } from "@/handoff/links";
import { newUnit } from "./homes";
import { signInAs, STRANGER } from "./users";

afterAll(() => db().$client.end());
afterEach(() => {
  vi.restoreAllMocks();
});

const settings = config.env();
const APP = "http://localhost:3001";
const ADA = { subject: "test", name: "Ada Lindqvist" }; // the tenant of the tests
const row = async (token: string) => (await db().select().from(handoffs).where(eq(handoffs.tokenHash, hashOf(token))))[0];
const expire = (token: string) =>
  db().update(handoffs).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(handoffs.tokenHash, hashOf(token)));

const portal = `Basic ${Buffer.from(`portal:${settings.PORTAL_SECRET}`).toString("base64")}`;
const ask = (body: unknown, authorization = portal) =>
  POST(new Request("http://test.local", { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body) }), {});

describe("the portal asks for a link", () => {
  test("the link has a token and nothing about the tenant", async () => {
    const unitId = await newUnit();
    const res = await ask({ ...ADA, unitId });
    expect([res.status, res.headers.get("cache-control")]).toEqual([201, "no-store"]);
    const { url, expiresIn } = await res.json();
    expect(url).toMatch(/^http:\/\/localhost:3001\/handoff\?t=rma_ho_[\w-]{43}$/);
    expect(expiresIn).toBe(120);
    const token = new URL(url).searchParams.get("t")!;
    const stored = await row(token);
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored).toMatchObject({ subject: "test", name: "Ada L.", unitId, spentAt: null });
    expect(stored.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(121_000);
  });

  test.each(["", "Basic", portal.slice(0, -4), `Basic ${Buffer.from(`other:${settings.PORTAL_SECRET}`).toString("base64")}`])(
    "wrong credentials %#: 401",
    async (authorization) => {
      expect((await ask(ADA, authorization)).status).toBe(401);
    },
  );

  test("without a secret in the settings nobody is the portal", async () => {
    vi.spyOn(config, "env").mockReturnValue({ ...settings, PORTAL_SECRET: undefined });
    expect((await ask(ADA, `Basic ${Buffer.from("portal:undefined").toString("base64")}`)).status).toBe(401);
  });

  test("it cannot ask for a role, for a home of somebody else, or with strange text", async () => {
    expect((await ask({ ...ADA, role: "manager" })).status).toBe(422);
    expect((await ask({ ...ADA, name: "Ada\nMaya" })).status).toBe(422);
    expect((await ask({ ...ADA, subject: " " })).status).toBe(422);
    expect((await ask({ subject: "stranger", name: "Bo", unitId: await newUnit() })).status).toBe(404);
    expect((await ask({ ...ADA, unitId: randomUUID() })).status).toBe(404);
  });

  test("old links are removed", async () => {
    const [old, recent] = [await createHandoff(ADA), await createHandoff(ADA)];
    await expire(recent);
    await db().update(handoffs).set({ expiresAt: sql`now() - interval '25 hours'` }).where(eq(handoffs.tokenHash, hashOf(old)));
    await createHandoff(ADA);
    expect([await row(old), (await row(recent)).name]).toEqual([undefined, "Ada L."]);
  });
});

describe("a token", () => {
  test("can be looked at many times and used once", async () => {
    const token = await createHandoff(ADA);
    const ready = { state: "ready", user: { id: "tenants:test", name: "Ada L.", role: "tenant" }, unitId: null };
    expect([await findHandoff(token), await findHandoff(token)]).toEqual([ready, ready]);
    expect(await spendHandoff(token)).toEqual(ready.user);
    expect(await spendHandoff(token)).toBeNull();
    expect(await findHandoff(token)).toEqual({ state: "used" });
  });

  test("twenty requests at the same moment: one gets the user", async () => {
    for (let round = 0; round < 5; round++) {
      const token = await createHandoff(ADA);
      const users = await Promise.all(Array.from({ length: 20 }, () => spendHandoff(token)));
      expect(users.filter(Boolean)).toHaveLength(1);
    }
  });

  test("ends after its time, and an unknown one is nothing", async () => {
    const token = await createHandoff(ADA);
    await expire(token);
    for (const wrong of [token, newToken(), "x", undefined, ["a"]]) {
      expect(await findHandoff(wrong)).toEqual({ state: "unknown" });
      expect(await spendHandoff(wrong)).toBeNull();
    }
  });
});

describe("the page", () => {
  const show = async (searchParams: Record<string, string | string[]>) =>
    renderToStaticMarkup(await HandoffPage({ params: Promise.resolve({}), searchParams: Promise.resolve(searchParams) }));
  const warn = () => vi.spyOn(console, "warn").mockImplementation(() => {});

  test("says whose account it is, and opening it uses nothing up", async () => {
    signInAs(null);
    const token = await createHandoff(ADA);
    await show({ t: token });
    const page = await show({ t: token });
    expect(page).toContain("Continue as Ada L.?");
    expect(page).not.toContain("You are signed in as");
    expect((await row(token)).spentAt).toBeNull();
  });

  test("says so if somebody else is signed in", async () => {
    signInAs({ ...STRANGER, name: "Bo" });
    expect(await show({ t: await createHandoff(ADA) })).toContain("You are signed in as Bo now.");
  });

  test("only the database decides what it shows, and only a ready link has a button", async () => {
    const log = warn();
    const used = await createHandoff(ADA);
    await spendHandoff(used);
    const pages = [await show({ t: used }), await show({ t: "x", name: "Ada", state: "ready" }), await show({}), await show({ t: ["a", "b"] })];
    expect(pages[0]).toContain("already used");
    for (const page of pages) expect(page).not.toContain("<button");
    expect(log.mock.calls).toEqual([["a used hand-off link was opened again"]]); // without the token
  });

  test("if the database is down, it offers to look again and nothing else", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const token = await createHandoff(ADA);
    vi.spyOn(db(), "select").mockImplementation(() => {
      throw new Error("down");
    });
    const page = await show({ t: token });
    expect(page).toContain(`<a href="${pathOf(token)}">Try again</a>`);
    expect(page).not.toContain("<button");
    expect(JSON.stringify(error.mock.calls)).not.toContain(token);
  });
});

describe("Continue", () => {
  const press = async (token: string) => {
    const form = new FormData();
    form.set("token", token);
    const digest: string = await continueAction(form).then(() => "", (err) => err.digest);
    return digest.split(";")[2]; // where Next.js would go
  };
  // Stands in for the cookies, and spends the token like the real one.
  const signIn = () =>
    vi.spyOn(auth, "signIn").mockImplementation(async (_provider, options) => {
      if (!(await spendHandoff((options as { token: string }).token))) throw new (await import("next-auth")).AuthError("refused");
    });

  test("leads to the home that the portal named, or to the start", async () => {
    const calls = signIn();
    const unitId = await newUnit();
    const token = await createHandoff({ ...ADA, unitId });
    expect(await press(token)).toBe(`/report/${unitId}`);
    // Auth.js would otherwise remember the address with the token.
    expect(calls).toHaveBeenCalledWith("handoff", { token, redirect: false, redirectTo: `/report/${unitId}` });
    expect(await press(await createHandoff(ADA))).toBe("/");
  });

  test("a second click goes back to the page, which says what is wrong", async () => {
    signIn();
    const token = await createHandoff(ADA);
    const goals = await Promise.all([press(token), press(token)]);
    expect(goals.sort()).toEqual(["/", pathOf(token)]);
    expect(await press(token)).toBe(pathOf(token));
    expect(await press("https://evil.example")).toBe("/handoff");
  });
});

describe("the endpoint of Auth.js", () => {
  const send = async (path: string, form?: Record<string, string>, cookie = "") => {
    const body = form && new URLSearchParams(form);
    const req = new NextRequest(`${APP}/api/auth/${path}`, { method: form ? "POST" : "GET", headers: { cookie }, body });
    return auth.handlers[form ? "POST" : "GET"](req);
  };
  const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

  test("another site cannot use it: without the CSRF cookie nothing is spent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const token = await createHandoff(ADA);
    const res = await send("callback/handoff", { token, csrfToken: "guessed" });
    expect(cookiesOf(res)).not.toContain("session-token=");
    expect((await findHandoff(token)).state).toBe("ready");
  });

  test("with it, the user is the same one as after a sign-in, and only once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const csrf = await send("csrf");
    const { csrfToken } = await csrf.json();
    const token = await createHandoff(ADA);
    const first = await send("callback/handoff", { token, csrfToken }, cookiesOf(csrf));
    const session = await (await send("session", undefined, cookiesOf(first))).json();
    expect(session.user).toEqual({ id: "tenants:test", name: "Ada L.", role: "tenant" });
    const second = await send("callback/handoff", { token, csrfToken }, cookiesOf(csrf));
    expect(cookiesOf(second)).not.toContain("session-token=");
  });
});

test.each([["Ada Lindqvist", "Ada L."], ["  Ada  de la Cruz ", "Ada C."], ["Ada", "Ada"], ["Ada östberg", "Ada Ö."], ["李雷", "李雷"], ["Ada 𝒵x", "Ada 𝒵."]])(
  "%o is shown as %s",
  (name, short) => {
    expect(shortName(name)).toBe(short);
  },
);
