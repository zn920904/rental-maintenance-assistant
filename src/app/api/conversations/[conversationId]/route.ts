import { getConversation, loadMessages } from "@/db/conversations";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";

// The conversation as the tenant saw it, for example after a reload.
export const GET = route(async (_req, ctx: RouteContext<"/api/conversations/[conversationId]">) => {
  const { id, status } = await getConversation(idFrom((await ctx.params).conversationId, "conversation"));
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
