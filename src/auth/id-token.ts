import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

// Checks the signature of an ID token. Auth.js checks its claims but trusts the connection
// for the rest, which is allowed. This app does not want to depend on that.

type Expected = { issuer: string; clientId: string };
type KeySet = ReturnType<typeof createRemoteJWKSet>;

const keySets = new Map<string, Promise<KeySet>>();

export async function verifyIdToken(token: string, { issuer, clientId }: Expected): Promise<JWTPayload> {
  // jose keeps the keys. A token with an unknown key loads them again, because providers replace
  // their keys, but at most every ten seconds, so bad tokens cannot flood the provider.
  const keys = keySets.get(issuer) ?? findKeys(issuer);
  keySets.set(issuer, keys);
  keys.catch(() => keySets.delete(issuer)); // a failure must not be remembered
  const { payload } = await jwtVerify(token, await keys, { issuer, audience: clientId, requiredClaims: ["sub", "exp"] });
  return payload;
}

async function findKeys(issuer: string) {
  const res = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`identity provider answered ${res.status}`);
  const { issuer: named, jwks_uri } = (await res.json()) as { issuer: string; jwks_uri: string };
  if (named !== issuer) throw new Error("identity provider names another issuer");
  return createRemoteJWKSet(new URL(jwks_uri), { cooldownDuration: 10_000 });
}
