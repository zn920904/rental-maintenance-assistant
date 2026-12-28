import "server-only";
import type { NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { env } from "@/config/env";
import { spendHandoff } from "@/db/handoffs";
import { roleOf, userIdOf, type Role, type User } from "./identity";
import { verifyIdToken } from "./id-token";
import { providers } from "./providers";

const EIGHT_HOURS = 8 * 60 * 60;

export function authConfig(): NextAuthConfig {
  const { APP_URL, AUTH_SECRET, STAFF_ROLE_CLAIM } = env();
  // Otherwise Auth.js would build its addresses from the Host header of the request.
  process.env.AUTH_URL = APP_URL;
  const known = providers();
  return {
    secret: AUTH_SECRET,
    trustHost: true,
    // The session is an encrypted cookie. It cannot be taken back, so it is short.
    session: { strategy: "jwt", maxAge: EIGHT_HOURS },
    pages: { signIn: "/sign-in", error: "/sign-in" },
    providers: [
      ...known.map(({ realm, issuer, clientId, clientSecret }) => ({
        id: realm,
        name: realm,
        type: "oidc" as const,
        issuer,
        clientId,
        clientSecret,
        checks: ["pkce" as const, "state" as const, "nonce" as const],
      })),
      // A link from the resident portal. Every way in goes through here, so none can use one twice.
      Credentials({ id: "handoff", credentials: { token: {} }, authorize: ({ token }) => spendHandoff(token) }),
    ],
    callbacks: {
      // `account` is there only at the moment of signing in.
      async jwt({ token, account, user }) {
        if (!account) return token;
        if (account.provider === "handoff") {
          const { id, name, role } = user as User;
          return { sub: id, name, role };
        }
        const provider = known.find(({ realm }) => realm === account.provider);
        if (!provider || !account.id_token) throw new Error("no ID token");
        const claims = await verifyIdToken(account.id_token, provider);
        // Without a stable id, a tenant would lose their conversations with the next sign-in.
        return {
          sub: userIdOf(provider.realm, claims.sub!),
          name: typeof claims.name === "string" ? claims.name : "Unnamed",
          role: roleOf(provider.realm, claims[STAFF_ROLE_CLAIM]),
        };
      },
      session: ({ session, token }) => ({
        expires: session.expires,
        user: { id: token.sub!, name: token.name ?? "", role: token.role as Role | null },
      }),
    },
  };
}
