import { createConversation } from "@/db/conversations";
import { onlyAllow, route } from "@/http/handler";
import { ConversationBody, readBody } from "@/http/input";

// Starts the conversation in which a tenant describes one problem.
export const POST = route(async (req) => {
  const { id } = await createConversation(await readBody(req, ConversationBody));
  return Response.json({ id }, { status: 201, headers: { Location: `/api/conversations/${id}` } });
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
