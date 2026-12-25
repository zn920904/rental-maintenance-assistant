import { getTicket, submitReport } from "@/db/tickets";
import { safetyInstructions } from "@/domain/triage";
import { onlyAllow, route } from "@/http/handler";
import { readBody, ReportBody } from "@/http/input";

// A tenant reports a problem. 201: stored now. 200: a retry of a stored report.
export const POST = route(async (req) => {
  const { reportId, ticketId, created } = await submitReport(await readBody(req, ReportBody));
  const ticket = await getTicket(ticketId);
  return Response.json(
    { reportId, safetyInstructions: safetyInstructions(ticket.triggers), ticket },
    { status: created ? 201 : 200, headers: { Location: `/api/tickets/${ticketId}` } },
  );
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
