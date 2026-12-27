import "server-only";
import { and, asc, count, eq } from "drizzle-orm";
import type { PhotoOutput } from "@/ai/output";
import { db } from "./client";
import { appliances, photoReadings } from "./schema";

type Key = { conversationId: string; imageHash: string; promptVersion: string; modelId: string };

export async function findReading(key: Key): Promise<PhotoOutput | undefined> {
  const [row] = await db()
    .select({ content: photoReadings.content })
    .from(photoReadings)
    .where(
      and(
        eq(photoReadings.conversationId, key.conversationId),
        eq(photoReadings.imageHash, key.imageHash),
        eq(photoReadings.promptVersion, key.promptVersion),
        eq(photoReadings.modelId, key.modelId),
      ),
    );
  return row?.content;
}

export async function countReadings(conversationId: string) {
  const [row] = await db()
    .select({ total: count() })
    .from(photoReadings)
    .where(eq(photoReadings.conversationId, conversationId));
  return row.total;
}

// Two requests at the same moment may both ask the model. The first answer is kept.
export async function saveReading(key: Key, content: PhotoOutput) {
  await db().insert(photoReadings).values({ ...key, content }).onConflictDoNothing();
}

export const appliancesOf = (unitId: string) =>
  db().select().from(appliances).where(eq(appliances.unitId, unitId)).orderBy(asc(appliances.id));
