import "server-only";
import { eq } from "drizzle-orm";
import { NotFoundError } from "@/domain/errors";
import { db } from "./client";
import { properties, units } from "./schema";

// Where a unit is. The emergency rules depend on it.
export async function getHome(unitId: string) {
  const [home] = await db()
    .select({
      name: properties.name,
      unit: units.label,
      jurisdiction: properties.jurisdiction,
      timeZone: properties.timeZone,
    })
    .from(units)
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .where(eq(units.id, unitId));
  if (!home) throw new NotFoundError("unit");
  return home;
}
