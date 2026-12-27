import { createHash } from "node:crypto";
import { AiCallError, toAiCallError } from "@/ai/errors";
import { imageTokens } from "@/ai/image-tokens";
import { getChatModel } from "@/ai/model";
import { askAboutPhoto, checkPhoto, PHOTO_PROMPT } from "@/ai/photo";
import { getConversation } from "@/db/conversations";
import { appliancesOf, countReadings, findReading, saveReading } from "@/db/photos";
import { CancelledError, ConversationClosedError } from "@/domain/errors";
import { onlyAllow, route } from "@/http/handler";
import { readPhoto } from "@/http/image";
import { idFrom } from "@/http/input";
import { Problem } from "@/http/problem";

type Ctx = RouteContext<"/api/conversations/[conversationId]/photo-readings">;

// Every photo is a paid call.
const MAX_PHOTOS = 10;

// Reads one photo and proposes a text for the next message. The photo itself is not stored.
export const POST = route(async (req, ctx: Ctx, requestId) => {
  const conversation = await getConversation(idFrom((await ctx.params).conversationId, "conversation"));
  if (conversation.status !== "open") throw new ConversationClosedError();
  const photo = await readPhoto(req);

  const imageHash = createHash("sha256").update(photo.bytes).digest("hex");
  const { output, usage, reused } = await read().catch((err) => {
    if (req.signal.aborted) throw new CancelledError();
    const failure = toAiCallError(err);
    if (!(failure instanceof AiCallError)) throw failure;
    console.warn(`[${requestId}] photo not read:`, failure.toLog());
    // A header can look fine and the picture can still be damaged. Trying again would not help.
    if (failure.reason === "bad_request") throw new Problem("image_unreadable", "send another photo");
    throw new Problem("photo_not_read", "describe the problem in words, or try again later");
  });

  const { width, height, type } = photo;
  return Response.json({
    // Checked again every time, because the registered appliances can change.
    ...checkPhoto(output, { ...conversation, appliances: await appliancesOf(conversation.unitId) }),
    image: { type, width, height, seenAs: imageTokens(photo) },
    usage,
    reused,
  });

  async function read() {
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
    if ((await countReadings(conversation.id)) >= MAX_PHOTOS) {
      throw new Problem("photo_limit", `at most ${MAX_PHOTOS} photos; describe the rest in words`);
    }
    const { output, usage } = await askAboutPhoto(chat, photo, req.signal);
    await saveReading(key, output);
    return { output, usage, reused: false };
  }
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
