import { signedIn } from "@/auth/signed-in";
import { createHash } from "node:crypto";
import { getOpenPhoto, markStored } from "@/db/photos";
import { MAX_IMAGE_BYTES } from "@/domain/image";
import { requireConversation } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { checkUpload } from "@/http/image";
import { idFrom } from "@/http/input";
import { Problem } from "@/http/problem";
import { photoStore } from "@/storage/store";

type Ctx = RouteContext<"/api/conversations/[conversationId]/photos/[photoId]/complete">;

// Reads the upload back and checks it. Only then does the photo count.
export const POST = route(async (_req, ctx: Ctx) => {
  const user = await signedIn();
  const { conversationId, photoId } = await ctx.params;
  const id = idFrom(conversationId, "conversation");
  await requireConversation(user, id, "conversation:write");
  const { photo } = await getOpenPhoto(id, idFrom(photoId, "photo"));
  const answer = () => Response.json({ id: photo.id, status: "stored" });
  if (photo.status === "stored") return answer();

  const store = photoStore();
  const bytes = await store.read(photo.storageKey, MAX_IMAGE_BYTES);
  if (!bytes) throw new Problem("upload_missing", "send the photo to the upload link first");
  try {
    checkUpload(bytes, photo);
  } catch (err) {
    // A refused file must not stay, because it can contain the tenant's location.
    await store.remove(photo.storageKey);
    throw err;
  }
  await markStored(photo.id, createHash("sha256").update(bytes).digest("hex"));
  return answer();
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
