import { signedIn } from "@/auth/signed-in";
import { requireConversation } from "@/db/access";
import { onlyAllow, problemFor, route } from "@/http/handler";
import { idFrom, readBody, TurnBody } from "@/http/input";
import { eventStream } from "@/http/sse";
import { startTurn } from "../../../take-turn";

type Ctx = RouteContext<"/api/conversations/[conversationId]/turns/stream">;

// The same answer as POST .../turns, sent as events:
//   partial  { message }  text to show while waiting; not checked yet, so never a button
//   reset    forget the text so far; the model looked something up instead of answering
//   final    the complete, checked and stored result
//   error    a problem; the status was already sent, so it is in the event
export const POST = route(async (req, ctx: Ctx, requestId) => {
  const user = await signedIn();
  const id = idFrom((await ctx.params).conversationId, "conversation");
  await requireConversation(user, id, "conversation:write");
  const answer = await startTurn(id, await readBody(req, TurnBody), requestId);
  return eventStream(req, async (send, gone) => {
    try {
      const result = await answer({
        signal: gone,
        onText: (message) => send("partial", { message }),
        onReset: () => send("reset", {}),
      });
      send("final", result);
    } catch (err) {
      const problem = problemFor(err, req, requestId);
      if (problem) send("error", problem.toBody(req, requestId));
    }
  });
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
