import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, count, eq, isNull, lt } from "drizzle-orm";
import type { PhotoOutput } from "@/ai/output";
import { ConversationClosedError, NotFoundError } from "@/domain/errors";
import { FILE_ENDINGS } from "@/domain/image";
import type { AnnouncedPhoto } from "@/http/image";
import type { PhotoStore } from "@/storage/store";
import { db } from "./client";
import { getConversation } from "./conversations";
import { appliances, photoReadings, photos, reports } from "./schema";

// A place for one upload. The key says nothing about the home or the tenant.
export async function announcePhoto(conversationId: string, photo: AnnouncedPhoto) {
  const storageKey = `photos/${randomUUID()}.${FILE_ENDINGS[photo.type]}`;
  const [created] = await db().insert(photos).values({ ...photo, conversationId, storageKey }).returning();
  return created;
}

export async function countPhotos(conversationId: string) {
  const [row] = await db().select({ total: count() }).from(photos).where(eq(photos.conversationId, conversationId));
  return row.total;
}

// A photo and its conversation, which must still be open.
export async function getOpenPhoto(conversationId: string, photoId: string) {
  const conversation = await getConversation(conversationId);
  if (conversation.status !== "open") throw new ConversationClosedError();
  const [photo] = await db()
    .select()
    .from(photos)
    .where(and(eq(photos.id, photoId), eq(photos.conversationId, conversationId)));
  if (!photo) throw new NotFoundError("photo");
  return { conversation, photo };
}

// From now on the photo is known to be a checked picture with exactly these bytes.
export async function markStored(photoId: string, sha256: string) {
  await db()
    .update(photos)
    .set({ status: "stored", sha256 })
    .where(and(eq(photos.id, photoId), eq(photos.status, "pending")));
}

export const photosOfTicket = (ticketId: string) =>
  db()
    .select({ id: photos.id, storageKey: photos.storageKey, width: photos.width, height: photos.height, reportId: reports.id })
    .from(photos)
    .innerJoin(reports, eq(reports.id, photos.reportId))
    .where(eq(reports.ticketId, ticketId))
    .orderBy(asc(reports.reportedAt), asc(photos.createdAt), asc(photos.id));

// Deletes photos that no report used. Returns how many.
export async function removeUnusedPhotos(store: PhotoStore, before: Date) {
  const unused = and(isNull(photos.reportId), lt(photos.createdAt, before));
  const found = await db().select({ id: photos.id }).from(photos).where(unused);
  let removed = 0;
  for (const { id } of found) {
    // The row goes first and comes back if the file cannot be deleted. The lock keeps a report
    // that is sent at this moment from using the photo.
    await db().transaction(async (tx) => {
      const [row] = await tx.delete(photos).where(and(eq(photos.id, id), unused)).returning();
      if (!row) return;
      await store.remove(row.storageKey);
      removed++;
    });
  }
  return removed;
}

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
