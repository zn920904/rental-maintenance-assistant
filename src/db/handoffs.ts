import "server-only";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { userIdOf, type User } from "@/auth/identity";
import { HANDOFF_SECONDS, hashOf, isToken, newToken, shortName } from "@/handoff/links";
import { requireHome } from "./access";
import { db } from "./client";
import { handoffs } from "./schema";

type Person = { subject: string; name: string; unitId?: string };

// The portal can speak only for tenants, so the kind of user is not something it can say.
const tenantOf = ({ subject, name }: { subject: string; name: string }): User => ({
  id: userIdOf("tenants", subject),
  name,
  role: "tenant",
});

export async function createHandoff({ subject, name, unitId }: Person) {
  const person = { subject, name: shortName(name) };
  // Better an error for the portal now than a page that is not found for the tenant later.
  if (unitId) await requireHome(tenantOf(person), unitId);
  // Kept for a day after their end, to tell a used link from an unknown one.
  await db().delete(handoffs).where(lt(handoffs.expiresAt, sql`now() - interval '1 day'`));
  const token = newToken();
  const expiresAt = sql`now() + make_interval(secs => ${HANDOFF_SECONDS})`;
  await db().insert(handoffs).values({ tokenHash: hashOf(token), ...person, unitId, expiresAt });
  return token;
}

export type Handoff = { state: "ready"; user: User; unitId: string | null } | { state: "used" | "unknown" };

// Looks and changes nothing, because mail scanners and link previews open links before people do.
export async function findHandoff(token: unknown): Promise<Handoff> {
  if (!isToken(token)) return { state: "unknown" };
  const [found] = await db()
    .select({
      subject: handoffs.subject,
      name: handoffs.name,
      unitId: handoffs.unitId,
      spentAt: handoffs.spentAt,
      live: sql<boolean>`${handoffs.expiresAt} > now()`,
    })
    .from(handoffs)
    .where(eq(handoffs.tokenHash, hashOf(token)));
  if (found?.spentAt) return { state: "used" };
  return found?.live ? { state: "ready", user: tenantOf(found), unitId: found.unitId } : { state: "unknown" };
}

// One statement, so of many requests at the same moment only one gets the user.
export async function spendHandoff(token: unknown): Promise<User | null> {
  if (!isToken(token)) return null;
  const [spent] = await db()
    .update(handoffs)
    .set({ spentAt: sql`now()` })
    .where(and(eq(handoffs.tokenHash, hashOf(token)), isNull(handoffs.spentAt), gt(handoffs.expiresAt, sql`now()`)))
    .returning({ subject: handoffs.subject, name: handoffs.name });
  return spent ? tenantOf(spent) : null;
}
