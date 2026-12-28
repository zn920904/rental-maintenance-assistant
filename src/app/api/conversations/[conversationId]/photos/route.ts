import { signedIn } from "@/auth/signed-in";
import { getConversation } from "@/db/conversations";
import { announcePhoto, countPhotos } from "@/db/photos";
import { ConversationClosedError } from "@/domain/errors";
import { requireConversation } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { idFrom, PhotoBody, readBody } from "@/http/input";
import { Problem } from "@/http/problem";
import { photoStore } from "@/storage/store";

type Ctx = RouteContext<"/api/conversations/[conversationId]/photos">;

const MAX_PHOTOS = 20;

// Gives permission for one upload. The photo goes straight to the storage and not through this server.
export const POST = route(async (req, ctx: Ctx) => {
  const user = await signedIn();
  const conversationId = idFrom((await ctx.params).conversationId, "conversation");
  await requireConversation(user, conversationId, "conversation:write");
  const { id, status } = await getConversation(conversationId);
  if (status !== "open") throw new ConversationClosedError();
  const body = await readBody(req, PhotoBody);
  if ((await countPhotos(id)) >= MAX_PHOTOS) throw new Problem("photo_limit", `at most ${MAX_PHOTOS} photos`);
  const photo = await announcePhoto(id, body);
  return Response.json({ id: photo.id, upload: await photoStore().uploadLink(photo.storageKey, body) }, { status: 201 });
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
