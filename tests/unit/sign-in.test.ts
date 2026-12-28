import { generateKeyPair, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as idpGet, POST as idpPost } from "@/app/api/dev-idp/[realm]/[...path]/route";
import { handlers } from "@/auth";
import { verifyIdToken } from "@/auth/id-token";
import { roleOf, safeCallback } from "@/auth/identity";
import { providers } from "@/auth/providers";
import * as config from "@/config/env";
import { DEV_CLIENT, rotateKey } from "@/dev-idp/provider";
import { DEV_USERS } from "@/dev-idp/users";

const APP = "http://localhost:3001";
const settings = config.env();

// The browser, this app and the provider, without a network. Every request is recorded.
let requests: string[];
let onIdp: (url: URL) => Response | null;
async function idp(input: RequestInfo | URL, init?: RequestInit) {
  const req = new Request(input, init);
  const url = new URL(req.url);
  requests.push(`${req.method} ${url.pathname}`);
  const [, , , realm, ...path] = url.pathname.split("/");
  const ctx = { params: Promise.resolve({ realm, path }) };
  return onIdp(url) ?? (req.method === "GET" ? idpGet(req, ctx) : idpPost(req, ctx));
}
beforeEach(() => {
  requests = [];
  onIdp = () => null;
  vi.stubGlobal("fetch", idp);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

class Browser {
  cookies = new Map<string, string>();
  async visit(url: string, body?: Record<string, string>) {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const init = { method: body ? "POST" : "GET", headers: { cookie }, body: body && new URLSearchParams(body) };
    const res = await handlers[body ? "POST" : "GET"](new NextRequest(url, init));
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = line.match(/^([^=]+)=([^;]*)/)!;
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return res;
  }
  async start(realm: string) {
    const { csrfToken } = await (await this.visit(`${APP}/api/auth/csrf`)).json();
    const res = await this.visit(`${APP}/api/auth/signin/${realm}`, { csrfToken, callbackUrl: `${APP}/report/x` });
    return new URL(res.headers.get("location")!);
  }
  finish = async (back: string) => (await this.visit(back)).headers.get("location")!;
  user = async () => (await (await this.visit(`${APP}/api/auth/session`)).json())?.user;
}
// Picks a person on the page of the provider and returns the address that leads back.
async function choose(authorize: URL, sub: string) {
  const form = new URLSearchParams(authorize.searchParams);
  form.set("sub", sub);
  return (await idp(authorize.origin + authorize.pathname, { method: "POST", body: form })).headers.get("location")!;
}
async function signIn(realm: string, sub: string, browser = new Browser()) {
  const goal = await browser.finish(await choose(await browser.start(realm), sub));
  return { browser, goal };
}
// Auth.js writes why a sign-in failed, and only there. The browser learns nothing about it.
const reasons = () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  return () => log.mock.calls.flat().map(String).join(" ");
};

describe("the whole way", () => {
  test("a tenant ends on the page they wanted, with the same id every time", async () => {
    const { browser, goal } = await signIn("tenants", "ada");
    expect(goal).toBe(`${APP}/report/x`);
    expect(await browser.user()).toEqual({ id: "tenants:ada", name: "Ada", role: "tenant" });
    expect(await (await signIn("tenants", "ada")).browser.user()).toMatchObject({ id: "tenants:ada" });
    expect(requests).toContain("GET /api/dev-idp/tenants/jwks");
    const cookie = [...browser.cookies].find(([name]) => name.includes("session-token"))![1];
    expect(Buffer.from(cookie.split(".")[0], "base64url").toString()).toContain('"enc"'); // encrypted, not only signed
  });

  test.each([["maya", "manager"], ["vic", "vendor"], ["nia", null]])("staff: %s is %s", async (sub, role) => {
    expect(await (await signIn("staff", sub)).browser.user()).toMatchObject({ id: `staff:${sub}`, role });
  });

  test("what is sent to the provider: a new state, nonce and challenge each time, and never the verifier", async () => {
    const [one, two] = [await new Browser().start("tenants"), await new Browser().start("tenants")];
    for (const name of ["state", "nonce", "code_challenge"]) {
      expect(one.searchParams.get(name)).toMatch(/.{20,}/);
      expect(one.searchParams.get(name)).not.toBe(two.searchParams.get(name));
    }
    expect(one.searchParams.get("redirect_uri")).toBe(`${APP}/api/auth/callback/tenants`);
    expect([...one.searchParams.keys()]).not.toContain("code_verifier");
  });
});

describe("attacks", () => {
  test("the answer to a sign-in of another browser is refused", async () => {
    const why = reasons();
    const back = await choose(await new Browser().start("tenants"), "bo");
    const victim = new Browser();
    await victim.start("tenants");
    expect(await victim.finish(back)).toContain("/sign-in?error=");
    expect(why()).toContain('"state"');
    expect(await victim.user()).toBeUndefined();
  });

  test("a code works once", async () => {
    const why = reasons();
    const browser = new Browser();
    const back = await choose(await browser.start("tenants"), "ada");
    const before = new Map(browser.cookies);
    await browser.finish(back);
    const second = new Browser();
    second.cookies = before;
    expect(await second.finish(back)).toContain("/sign-in?error=");
    expect(why()).toContain("error in the response body");
  });

  test("a token signed with a key that the provider does not have is refused", async () => {
    const why = reasons();
    const browser = new Browser();
    const authorize = await browser.start("staff");
    const back = await choose(authorize, "nia");
    const { privateKey } = await generateKeyPair("ES256");
    const forged = await new SignJWT({ role: "manager", nonce: authorize.searchParams.get("nonce")! })
      .setProtectedHeader({ alg: "ES256", kid: "forged" })
      .setIssuer(`${APP}/api/dev-idp/staff`).setAudience(DEV_CLIENT.id).setSubject("maya")
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    onIdp = (url) => (url.pathname.endsWith("/token") ? Response.json({ access_token: "x", token_type: "Bearer", id_token: forged }) : null);
    expect(await browser.finish(back)).toContain("/sign-in?error=");
    expect(why()).toContain("JWKSNoMatchingKey");
    expect(await browser.user()).toBeUndefined();
  });

  test("the address of another site is not a goal", async () => {
    const browser = new Browser();
    const { csrfToken } = await (await browser.visit(`${APP}/api/auth/csrf`)).json();
    const res = await browser.visit(`${APP}/api/auth/signin/tenants`, { csrfToken, callbackUrl: "https://evil.example/" });
    expect(await browser.finish(await choose(new URL(res.headers.get("location")!), "ada"))).toBe(APP);
  });

  test("the Host header does not change where the provider sends people", async () => {
    const browser = new Browser();
    const { csrfToken } = await (await browser.visit("http://evil.example/api/auth/csrf")).json();
    const res = await browser.visit("http://evil.example/api/auth/signin/tenants", { csrfToken });
    expect(new URL(res.headers.get("location")!).searchParams.get("redirect_uri")).toBe(`${APP}/api/auth/callback/tenants`);
  });
});

describe("the provider for development", () => {
  const ask = async (change: Record<string, string | null> = {}) => {
    const url = await new Browser().start("tenants");
    for (const [name, value] of Object.entries(change)) {
      if (value === null) url.searchParams.delete(name);
      else url.searchParams.set(name, value);
    }
    return url;
  };

  test("shows the people, cannot be framed, and takes no person from the address", async () => {
    const res = await idp(await ask({ sub: "bo", state: '"><script>' }));
    const page = await res.text();
    for (const { name } of DEV_USERS.tenants) expect(page).toContain(name);
    expect(page).not.toContain("<script>");
    expect(page).not.toContain('type="hidden" name="sub"');
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  test.each([
    [{ client_id: "other" }, "client_id"],
    [{ redirect_uri: `${APP}/api/auth/callback/tenants/../evil` }, "redirect_uri"],
    [{ redirect_uri: `${APP}/api/auth/callback/tenants.evil.example` }, "redirect_uri"],
    [{ response_type: "token" }, "response_type"],
    [{ scope: "profile" }, "scope"],
    [{ code_challenge: null }, "PKCE"],
    [{ code_challenge_method: "plain" }, "PKCE"],
  ])("refuses %o and sends nobody away", async (change, reason) => {
    const url = await ask(change);
    const res = await idp(url);
    expect([res.status, res.headers.get("location")]).toEqual([400, null]);
    expect(await res.text()).toContain(reason);
    url.searchParams.set("sub", "ada");
    expect((await idp(url.origin + url.pathname, { method: "POST", body: url.searchParams })).status).toBe(400);
  });

  const VERIFIER = "a-verifier-that-is-long-enough-for-the-protocol-1234";
  const CHALLENGE = "code_challenge";
  async function exchange(change: Record<string, string> = {}, { realm = "tenants", secret = DEV_CLIENT.secret } = {}) {
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER))).toString("base64url");
    const code = new URL(await choose(await ask({ [CHALLENGE]: digest }), "ada")).searchParams.get("code")!;
    const form = { grant_type: "authorization_code", code, code_verifier: VERIFIER, redirect_uri: `${APP}/api/auth/callback/tenants`, ...change };
    const authorization = `Basic ${Buffer.from(`${DEV_CLIENT.id}:${secret}`).toString("base64")}`;
    const send = async () => (await idp(`${APP}/api/dev-idp/${realm}/token`, { method: "POST", headers: { authorization }, body: new URLSearchParams(form) })).status;
    return { send };
  }

  test("a code is for one client, one verifier, one address, one realm and one try", async () => {
    const { send } = await exchange();
    expect([await send(), await send()]).toEqual([200, 400]);
    expect(await (await exchange({}, { secret: "wrong" })).send()).toBe(401);
    expect(await (await exchange({ code_verifier: `${VERIFIER}x` })).send()).toBe(400);
    expect(await (await exchange({ redirect_uri: `${APP}/other` })).send()).toBe(400);
    expect(await (await exchange({ grant_type: "password" })).send()).toBe(400);
    expect(await (await exchange({}, { realm: "staff" })).send()).toBe(400);
  });

  test("a code is good for one minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { send } = await exchange();
    vi.setSystemTime(Date.now() + 60_000);
    expect(await send()).toBe(400);
  });

  test("does not exist in a production build or in another environment", async () => {
    const paths = [".well-known/openid-configuration", "jwks", "authorize"];
    const statuses = () => Promise.all(paths.map(async (path) => (await idp(`${APP}/api/dev-idp/tenants/${path}`)).status));
    expect(await statuses()).toEqual([200, 200, 400]);
    vi.stubEnv("NODE_ENV", "production");
    expect(await statuses()).toEqual([404, 404, 404]);
    expect((await idp(`${APP}/api/dev-idp/tenants/token`, { method: "POST" })).status).toBe(404);
    expect(providers()).toEqual([]);
    vi.unstubAllEnvs();
    vi.spyOn(config, "env").mockReturnValue({ ...settings, APP_ENV: "staging" });
    expect(await statuses()).toEqual([404, 404, 404]);
    expect(providers()).toEqual([]);
  });

  test("a real provider in the settings replaces it", () => {
    const real = { STAFF_ISSUER: "https://id.example", STAFF_CLIENT_ID: "c", STAFF_CLIENT_SECRET: "s" };
    expect(providers({ ...settings, ...real })).toMatchObject([
      { realm: "tenants", issuer: `${APP}/api/dev-idp/tenants` },
      { realm: "staff", issuer: "https://id.example", clientId: "c", clientSecret: "s" },
    ]);
  });
});

describe("the signature of an ID token", () => {
  const issuer = `${APP}/api/dev-idp/tenants`;
  const expected = { issuer, clientId: DEV_CLIENT.id };
  let token = "";
  // Signs in once more and keeps the token that the provider gave out.
  const freshToken = async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await idp(input, init);
      if (String(input).endsWith("/token")) token = (await res.clone().json()).id_token;
      return res;
    });
    await signIn("tenants", "ada");
    vi.stubGlobal("fetch", real);
    requests = [];
    return token;
  };
  const keyRequests = () => requests.filter((r) => r.endsWith("/jwks")).length;

  test("keys are loaded once, and again after the provider replaced them, but not all the time", async () => {
    reasons();
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await freshToken();
    expect((await verifyIdToken(first, expected)).sub).toBe("ada");
    expect(keyRequests()).toBe(0);

    await rotateKey();
    await freshToken(); // fails inside: the keys were loaded a moment ago
    await expect(verifyIdToken(token, expected)).rejects.toThrow("no applicable key");
    expect(keyRequests()).toBe(0);
    vi.setSystemTime(Date.now() + 10_001);
    expect((await verifyIdToken(token, expected)).sub).toBe("ada");
    expect(keyRequests()).toBe(1);
  });

  test("another audience or issuer is refused", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    const good = await freshToken();
    await expect(verifyIdToken(good, { ...expected, clientId: "other" })).rejects.toThrow('"aud"');
    await expect(verifyIdToken(good, { ...expected, issuer: `${APP}/api/dev-idp/staff` })).rejects.toThrow('"iss"');
  });

  test("a provider that was down is asked again", async () => {
    const elsewhere = { issuer: "https://id.example/x", clientId: "c" };
    onIdp = () => new Response(null, { status: 503 });
    await expect(verifyIdToken("a.b.c", elsewhere)).rejects.toThrow("503");
    await expect(verifyIdToken("a.b.c", elsewhere)).rejects.toThrow("503");
    expect(requests).toHaveLength(2);
  });
});

test.each([
  ["tenants", "manager", "tenant"], ["tenants", undefined, "tenant"],
  ["staff", "manager", "manager"], ["staff", "vendor", "vendor"], ["staff", ["readers", "vendor"], "vendor"],
  ["staff", "admin", null], ["staff", "tenant", null], ["staff", undefined, null],
] as const)("the %s provider says %o: %s", (realm, claim, role) => {
  expect(roleOf(realm, claim)).toBe(role);
});

test.each([
  ["/report/1?x=2", "/report/1?x=2"], [`${APP}/report/1`, "/report/1"],
  ["https://evil.example/", "/"], ["//evil.example", "/"], ["/\t/evil.example", "/"], ["/\\evil.example", "/"],
  ["/sign-in", "/"], [`${APP}/sign-in?error=x`, "/"], ["javascript:alert(1)", "/"], [`${APP}.evil.example/`, "/"], [undefined, "/"], [["/a"], "/"],
])("after signing in, %o leads to %s", (value, goal) => {
  expect(safeCallback(value, APP)).toBe(goal);
});
