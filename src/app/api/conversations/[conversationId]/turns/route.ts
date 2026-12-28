import { signedIn } from "@/auth/signed-in";
import { requireConversation } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { idFrom, readBody, TurnBody } from "@/http/input";
import { startTurn } from "../../take-turn";

type Ctx = RouteContext<"/api/conversations/[conversationId]/turns">;

// Stores one message of the tenant and answers it. Sending it again returns the same answer.
export const POST = route(async (req, ctx: Ctx, requestId) => {
  const user = await signedIn();
  const id = idFrom((await ctx.params).conversationId, "conversation");
  await requireConversation(user, id, "conversation:write");
  const answer = await startTurn(id, await readBody(req, TurnBody), requestId);
  return Response.json(await answer({ signal: req.signal }));
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
