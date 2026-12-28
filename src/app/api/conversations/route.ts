import { signedIn } from "@/auth/signed-in";
import { createConversation } from "@/db/conversations";
import { emergencyOf } from "@/domain/triage";
import { requireHome } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { ConversationBody, readBody } from "@/http/input";

// Starts the conversation in which a tenant describes one problem.
export const POST = route(async (req) => {
  const user = await signedIn();
  const body = await readBody(req, ConversationBody);
  await requireHome(user, body.unitId);
  const { id, home } = await createConversation({ ...body, userId: user.id });
  // The answers alone can mean danger, and advice must not wait for the first message.
  const emergency = emergencyOf({ description: "", safety: body.safety, ...home, now: new Date() });
  return Response.json({ id, emergency }, { status: 201, headers: { Location: `/api/conversations/${id}` } });
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
