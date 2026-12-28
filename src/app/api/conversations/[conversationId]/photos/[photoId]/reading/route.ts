import { signedIn } from "@/auth/signed-in";
import { createHash } from "node:crypto";
import { AiCallError, toAiCallError } from "@/ai/errors";
import { imageTokens } from "@/ai/image-tokens";
import { getChatModel } from "@/ai/model";
import { askAboutPhoto, checkPhoto, droppedFrom, PHOTO_PROMPT } from "@/ai/photo";
import { appliancesOf, countReadings, findReading, getOpenPhoto, saveReading } from "@/db/photos";
import { CancelledError } from "@/domain/errors";
import { MAX_IMAGE_BYTES } from "@/domain/image";
import { requireConversation } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";
import { Problem } from "@/http/problem";
import { photoStore } from "@/storage/store";

type Ctx = RouteContext<"/api/conversations/[conversationId]/photos/[photoId]/reading">;

// Every photo is a paid call.
const MAX_READINGS = 10;

// Reads a stored photo and proposes a text for the next message.
export const POST = route(async (req, ctx: Ctx, requestId) => {
  const user = await signedIn();
  const { conversationId, photoId } = await ctx.params;
  const id = idFrom(conversationId, "conversation");
  await requireConversation(user, id, "conversation:write");
  const { conversation, photo } = await getOpenPhoto(id, idFrom(photoId, "photo"));
  const { type, width, height, sha256, storageKey } = photo;
  if (!sha256) throw new Problem("upload_missing", "complete the upload first");

  const { output, usage, reused } = await read(sha256).catch((err) => {
    if (req.signal.aborted) throw new CancelledError();
    const failure = toAiCallError(err);
    if (!(failure instanceof AiCallError)) throw failure;
    console.warn(`[${requestId}] photo not read:`, failure.toLog());
    // A header can look fine and the picture can still be damaged. Trying again would not help.
    if (failure.reason === "bad_request") throw new Problem("image_unreadable", "send another photo");
    throw new Problem("photo_not_read", "describe the problem in words, or try again later");
  });

  const dropped = droppedFrom(output);
  if (dropped.length > 0) console.warn(`[${requestId}] guard: photo without ${dropped.join(", ")}`);
  return Response.json({
    // Checked again every time, because the registered appliances can change.
    ...checkPhoto(output, { ...conversation, appliances: await appliancesOf(conversation.unitId) }),
    image: { type, width, height, seenAs: imageTokens({ width, height }) },
    usage,
    reused,
  });

  async function read(imageHash: string) {
    const chat = await getChatModel();
    const key = {
      conversationId: conversation.id,
      imageHash,
      promptVersion: PHOTO_PROMPT.version,
      modelId: chat.modelId,
    };
    // The same photo again, for example after a lost connection: no second call.
    const stored = await findReading(key);
    if (stored) return { output: stored, usage: null, reused: true };
    if ((await countReadings(conversation.id)) >= MAX_READINGS) {
      throw new Problem("photo_limit", `at most ${MAX_READINGS} photos are read; describe the rest in words`);
    }
    const bytes = await photoStore().read(storageKey, MAX_IMAGE_BYTES);
    // Only the bytes that were checked
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== imageHash) throw new Problem("upload_missing");
    const { output, usage } = await askAboutPhoto(chat, { bytes, type }, req.signal);
    await saveReading(key, output);
    return { output, usage, reused: false };
  }
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
