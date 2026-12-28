// Who somebody is and what kind of user, from the answer of an identity provider.

export const REALMS = ["tenants", "staff"] as const;
export type Realm = (typeof REALMS)[number];

const STAFF_ROLES = ["manager", "vendor"] as const;
export type Role = "tenant" | (typeof STAFF_ROLES)[number];

// null: a real person whose account gives them nothing here
export type User = { id: string; name: string; role: Role | null };

// Two providers may use the same subject for two people.
export const userIdOf = (realm: Realm, subject: string) => `${realm}:${subject}`;

// The provider decides which roles are possible. A tenant account cannot become a manager,
// whatever its token says. Some providers send one role, others a list of groups.
export function roleOf(realm: Realm, claim: unknown): Role | null {
  if (realm === "tenants") return "tenant";
  const claimed: unknown[] = Array.isArray(claim) ? claim : [claim];
  return STAFF_ROLES.find((role) => claimed.includes(role)) ?? null;
}

// Where to go after signing in: only a page of this app. The address is parsed the way a browser
// does it, because "/\t/evil.example" does not look like another site but is one.
export function safeCallback(value: unknown, appUrl: string, fallback = "/") {
  if (typeof value !== "string" || !URL.canParse(value, appUrl)) return fallback;
  const url = new URL(value, appUrl);
  if (url.origin !== new URL(appUrl).origin) return fallback;
  // Signing out leaves the sign-in page behind as the last goal. Nobody wants to end there again.
  return url.pathname === "/sign-in" ? fallback : url.pathname + url.search;
}
