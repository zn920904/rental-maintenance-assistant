import { runIntake } from "@/ai/intake";
import { getChatModel } from "@/ai/model";
import { onlyAllow, problemFor, route } from "@/http/handler";
import { eventStream } from "@/http/sse";
import { loadIntake } from "../load";

// The same answer as POST /api/intake, sent as events:
//   partial  { message }  text to show while waiting; not checked yet, so never a button
//   final    the complete, checked result
//   error    a problem; the status was already sent, so it is in the event
export const POST = route(async (req, _ctx, requestId) => {
  const { input, onAiFailure } = await loadIntake(req, requestId);
  return eventStream(req, async (send, gone) => {
    try {
      const onText = (message: string) => send("partial", { message });
      send("final", await runIntake(input, getChatModel, { onAiFailure, onText, signal: gone }));
    } catch (err) {
      const problem = problemFor(err, req, requestId);
      if (problem) send("error", problem.toBody(req, requestId));
    }
  });
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
