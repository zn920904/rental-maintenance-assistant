import { signedIn } from "@/auth/signed-in";
import { requireConversation } from "@/db/access";
import { shareConversation, stopSharing } from "@/db/shares";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";

type Ctx = RouteContext<"/api/conversations/[conversationId]/share">;

async function ownConversation(ctx: Ctx) {
  const user = await signedIn();
  const id = idFrom((await ctx.params).conversationId, "conversation");
  await requireConversation(user, id, "conversation:share");
  return id;
}

// The author lets the managers of the property read the conversation. Again: from now on.
export const PUT = route(async (_req, ctx: Ctx) => Response.json(await shareConversation(await ownConversation(ctx))));

// Takes it back. Counts from the next request on.
export const DELETE = route(async (_req, ctx: Ctx) => {
  await stopSharing(await ownConversation(ctx));
  return new Response(null, { status: 204 });
});

export const { GET, POST, PATCH, OPTIONS } = onlyAllow("PUT", "DELETE");
