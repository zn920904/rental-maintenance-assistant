import { randomUUID } from "node:crypto";
import { db } from "@/db/client";
import { memberships, properties, units } from "@/db/schema";
import type { ReportInput } from "@/db/tickets";
import type { Jurisdiction } from "@/domain/types";
import { MANAGER, TENANT } from "./users";

export const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };

// Every test gets its own home, so tests never see each other's tickets. The tenant and the manager
// of the tests belong to all of them.
export async function newUnit(jurisdiction: Jurisdiction = "US-CA") {
  const timeZone = jurisdiction === "US-CA" ? "America/Los_Angeles" : "America/Chicago";
  const [property] = await db()
    .insert(properties)
    .values({ name: "Test", jurisdiction, timeZone })
    .returning();
  const [unit] = await db().insert(units).values({ propertyId: property.id, label: "1" }).returning();
  await db().insert(memberships).values([
    { userId: TENANT.id, unitId: unit.id },
    { userId: MANAGER.id, propertyId: property.id },
  ]);
  return unit.id;
}

export function reportFor(unitId: string, change: Partial<ReportInput> = {}): ReportInput {
  return {
    unitId,
    userId: TENANT.id,
    clientRequestId: randomUUID(),
    category: "plumbing",
    description: "The kitchen tap drips",
    safety: SAFE,
    ...change,
  };
}
