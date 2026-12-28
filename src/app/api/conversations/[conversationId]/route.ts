import { signedIn } from "@/auth/signed-in";
import { getConversation, loadMessages } from "@/db/conversations";
import { requireConversation } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";

// The conversation as the tenant saw it, for example after a reload.
export const GET = route(async (_req, ctx: RouteContext<"/api/conversations/[conversationId]">) => {
  const user = await signedIn();
  const conversationId = idFrom((await ctx.params).conversationId, "conversation");
  await requireConversation(user, conversationId);
  const { id, status } = await getConversation(conversationId);
  const messages = await loadMessages(id);
  return Response.json({
    id,
    status,
    messages: messages.map(({ id, role, text, turn, replyTo, createdAt }) => ({
      id,
      role,
      text,
      turn,
      replyTo,
      createdAt,
    })),
  });
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
