import { runIntake } from "@/ai/intake";
import { getChatModel } from "@/ai/model";
import { getHome } from "@/db/homes";
import { onlyAllow, route } from "@/http/handler";
import { IntakeBody, readBody } from "@/http/input";

// The next step of a repair request. Nothing is stored until the tenant sends the report.
export const POST = route(async (req, _ctx, requestId) => {
  const { unitId, messages, safety } = await readBody(req, IntakeBody);
  const home = await getHome(unitId);
  const result = await runIntake({ messages, safety, home }, getChatModel, (failure) =>
    console.warn(`[${requestId}] intake continues without the model:`, failure.toLog()),
  );
  return Response.json(result);
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
