import { writeBrief } from "@/ai/brief";
import { getChatModel } from "@/ai/model";
import { env } from "@/config/env";
import { briefStore } from "@/db/briefs";
import { getTicket } from "@/db/tickets";
import { onlyAllow, route } from "@/http/handler";
import { audienceFrom, ticketIdFrom } from "@/http/input";
import { Problem } from "@/http/problem";

type Ctx = RouteContext<"/api/tickets/[ticketId]/brief">;

export const GET = route(async (req, { params }: Ctx, requestId) => {
  const audience = audienceFrom(req);
  // The caller names the audience, so until there is a sign-in this works only as a local preview.
  if (!env().STAFF_PREVIEW) throw new Problem("sign_in_required", `the ${audience} brief needs a staff account`);

  const ticket = await getTicket(ticketIdFrom((await params).ticketId));
  const result = await writeBrief(ticket, audience, getChatModel, briefStore, (failure) =>
    console.warn(`[${requestId}] brief without a summary:`, failure.toLog()),
  );
  return Response.json(result);
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
