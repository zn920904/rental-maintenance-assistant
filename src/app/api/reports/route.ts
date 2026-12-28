import { noteSuspicions } from "@/ai/untrusted";
import { signedIn } from "@/auth/signed-in";
import { getTicket, submitReport } from "@/db/tickets";
import { safetyInstructions } from "@/domain/triage";
import { ticketFor } from "@/domain/ticket-view";
import { requireHome } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { readBody, ReportBody } from "@/http/input";

// A tenant reports a problem. 201: stored now. 200: a retry of a stored report.
export const POST = route(async (req, _ctx, requestId) => {
  const user = await signedIn();
  const body = await readBody(req, ReportBody);
  await requireHome(user, body.unitId);
  const { reportId, ticketId, created } = await submitReport({ ...body, userId: user.id });
  if (created) noteSuspicions(requestId, body.description);
  const ticket = await getTicket(ticketId);
  return Response.json(
    { reportId, safetyInstructions: safetyInstructions(ticket.triggers), ticket: ticketFor(user, ticket) },
    { status: created ? 201 : 200, headers: { Location: `/api/tickets/${ticketId}` } },
  );
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
