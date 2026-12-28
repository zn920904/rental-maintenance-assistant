import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from "jose";
import type { Realm } from "@/auth/identity";
import { env, type Env } from "@/config/env";
import { DEV_USERS } from "./users";

// A small OpenID Connect provider for development. It speaks the real protocol, but "signing in"
// means picking an invented person. It has no passwords, so it must never run in production.

export const DEV_CLIENT = { id: "rental-dev", secret: "for-development-only" };
const CODE_LIFETIME_MS = 60_000;

// Two conditions, because one forgotten variable must not be enough. Next.js fixes NODE_ENV when
// it builds, so in a production build this is always false.
export const devIdpEnabled = (settings: Env = env()) =>
  process.env.NODE_ENV !== "production" && settings.APP_ENV === "development";

export const devIssuer = (appUrl: string, realm: Realm) => new URL(`/api/dev-idp/${realm}`, appUrl).href;
export const redirectUri = (appUrl: string, realm: Realm) => new URL(`/api/auth/callback/${realm}`, appUrl).href;

type Grant = { realm: Realm; sub: string; redirect: string; challenge: string; nonce: string | null; expiresAt: number };
type SigningKey = { kid: string; privateKey: CryptoKey; jwk: JWK };
type State = { codes: Map<string, Grant>; key?: Promise<SigningKey> };

// Next.js loads modules more than once, and a code has to be found again.
const store = globalThis as unknown as { rentalDevIdp?: State };
const state = (): State => (store.rentalDevIdp ??= { codes: new Map() });

async function newKey(): Promise<SigningKey> {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const kid = randomBytes(8).toString("hex");
  return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" } };
}
const signingKey = () => (state().key ??= newKey());
export const rotateKey = () => (state().key = newKey());
export const publicKeys = async () => ({ keys: [(await signingKey()).jwk] });

export function discovery(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    // Auth.js insists on this address but reads everything from the ID token.
    userinfo_endpoint: `${issuer}/userinfo`,
    jwks_uri: `${issuer}/jwks`,
    response_types_supported: ["code"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["ES256"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic"],
    authorization_response_iss_parameter_supported: true,
  };
}

// What is wrong with a request to sign in, or null
export function refusalOf(params: URLSearchParams, expectedRedirect: string) {
  if (params.get("client_id") !== DEV_CLIENT.id) return "unknown client_id";
  // The whole address, not its beginning. Otherwise the code could be sent to somebody else.
  if (params.get("redirect_uri") !== expectedRedirect) return "redirect_uri is not registered";
  if (params.get("response_type") !== "code") return "response_type must be code";
  if (!params.get("scope")?.split(" ").includes("openid")) return "scope must include openid";
  const challenge = params.get("code_challenge") ?? "";
  if (params.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge)) return "PKCE with S256 is needed";
  return null;
}

// The address that brings the browser back with a code, or null for an unknown person
export function grantCode(realm: Realm, params: URLSearchParams, issuer: string, now = Date.now()) {
  const sub = params.get("sub") ?? "";
  if (!DEV_USERS[realm].some((user) => user.sub === sub)) return null;
  const { codes } = state();
  for (const [code, grant] of codes) if (grant.expiresAt <= now) codes.delete(code);

  const code = randomBytes(32).toString("base64url");
  const redirect = params.get("redirect_uri")!;
  codes.set(code, {
    realm, sub, redirect,
    challenge: params.get("code_challenge")!,
    nonce: params.get("nonce"),
    expiresAt: now + CODE_LIFETIME_MS,
  });
  const back = new URL(redirect);
  back.searchParams.set("code", code);
  if (params.has("state")) back.searchParams.set("state", params.get("state")!);
  back.searchParams.set("iss", issuer);
  return back.href;
}

const sameText = (a: string, b: string) => {
  const [x, y] = [a, b].map((text) => createHash("sha256").update(text).digest());
  return timingSafeEqual(x, y);
};

export function isClient(authorization: string | null) {
  const expected = Buffer.from(`${DEV_CLIENT.id}:${DEV_CLIENT.secret}`).toString("base64");
  return sameText(authorization ?? "", `Basic ${expected}`);
}

// Exchanges a code for an ID token, or returns null
export async function exchangeCode(realm: Realm, form: URLSearchParams, issuer: string, now = Date.now()) {
  const code = form.get("code") ?? "";
  const grant = state().codes.get(code);
  // Used up by the first try, also a wrong one
  state().codes.delete(code);
  const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
  if (
    form.get("grant_type") !== "authorization_code" ||
    !grant ||
    grant.expiresAt <= now ||
    grant.realm !== realm ||
    grant.redirect !== form.get("redirect_uri") ||
    !sameText(grant.challenge, challenge)
  ) {
    return null;
  }
  const { name, role } = DEV_USERS[realm].find((user) => user.sub === grant.sub)!;
  const { kid, privateKey } = await signingKey();
  const seconds = Math.floor(now / 1000);
  return new SignJWT({ name, ...(role && { role }), ...(grant.nonce && { nonce: grant.nonce }) })
    .setProtectedHeader({ alg: "ES256", kid })
    .setIssuer(issuer)
    .setAudience(DEV_CLIENT.id)
    .setSubject(grant.sub)
    .setIssuedAt(seconds)
    .setExpirationTime(seconds + 300)
    .sign(privateKey);
}
