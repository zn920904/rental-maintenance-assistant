import type { AiCallError } from "@/ai/errors";
import type { FindTickets } from "@/ai/tools";
import { getHome } from "@/db/homes";
import { relatedTickets } from "@/db/tickets";
import { describeForLog } from "@/http/handler";
import { IntakeBody, readBody } from "@/http/input";

// Everything that can still fail with an ordinary status code.
export async function loadIntake(req: Request, requestId: string) {
  const { unitId, messages, safety } = await readBody(req, IntakeBody);
  // The home comes from the request, never from the model. A failed search must not reach the
  // model as an error, because database errors contain the query and its values.
  const findTickets: FindTickets = async (category) => {
    try {
      return await relatedTickets(unitId, category);
    } catch (err) {
      console.error(`[${requestId}] ticket search failed:`, describeForLog(err));
      return null;
    }
  };
  return {
    input: { messages, safety, home: await getHome(unitId) },
    options: {
      findTickets,
      onAiFailure: (failure: AiCallError) =>
        console.warn(`[${requestId}] intake continues without the model:`, failure.toLog()),
    },
  };
}
