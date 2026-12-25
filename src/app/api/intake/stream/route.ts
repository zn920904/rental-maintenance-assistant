import { runIntake } from "@/ai/intake";
import { getChatModel } from "@/ai/model";
import { onlyAllow, problemFor, route } from "@/http/handler";
import { eventStream } from "@/http/sse";
import { loadIntake } from "../load";

// The same answer as POST /api/intake, sent as events:
//   partial  { message }  text to show while waiting; not checked yet, so never a button
//   reset    forget the text so far; the model looked something up instead of answering
//   final    the complete, checked result
//   error    a problem; the status was already sent, so it is in the event
export const POST = route(async (req, _ctx, requestId) => {
  const { input, options } = await loadIntake(req, requestId);
  return eventStream(req, async (send, gone) => {
    try {
      const result = await runIntake(input, getChatModel, {
        ...options,
        onText: (message) => send("partial", { message }),
        onReset: () => send("reset", {}),
        signal: gone,
      });
      send("final", result);
    } catch (err) {
      const problem = problemFor(err, req, requestId);
      if (problem) send("error", problem.toBody(req, requestId));
    }
  });
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
