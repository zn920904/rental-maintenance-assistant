import { getHome } from "@/db/homes";
import type { AiCallError } from "@/ai/errors";
import { IntakeBody, readBody } from "@/http/input";

// Everything that can still fail with an ordinary status code.
export async function loadIntake(req: Request, requestId: string) {
  const { unitId, messages, safety } = await readBody(req, IntakeBody);
  return {
    input: { messages, safety, home: await getHome(unitId) },
    onAiFailure: (failure: AiCallError) =>
      console.warn(`[${requestId}] intake continues without the model:`, failure.toLog()),
  };
}
