import { runIntake } from "@/ai/intake";
import { getChatModel } from "@/ai/model";
import { onlyAllow, route } from "@/http/handler";
import { loadIntake } from "./load";

// The next step of a repair request. Nothing is stored until the tenant sends the report.
export const POST = route(async (req, _ctx, requestId) => {
  const { input, onAiFailure } = await loadIntake(req, requestId);
  return Response.json(await runIntake(input, getChatModel, { onAiFailure, signal: req.signal }));
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
