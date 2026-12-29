import { signedIn } from "@/auth/signed-in";
import { requireTicket } from "@/db/access";
import { findDispatch, requestDispatch } from "@/db/dispatches";
import { onlyAllow, route } from "@/http/handler";
import { DispatchBody, idFrom, readBody } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]/dispatches">;

// Starts the search for a company and answers at once. The address in Location says how far it is.
// The same clientRequestId is the same run, so a click that is sent again asks nobody twice.
export const POST = route(async (req, { params }: Ctx) => {
  const user = await signedIn();
  const ticketId = idFrom((await params).ticketId, "ticket");
  await requireTicket(user, ticketId, "ticket:dispatch");
  const { clientRequestId } = await readBody(req, DispatchBody);
  const { id } = await requestDispatch(ticketId, clientRequestId, user.id);
  const { status } = (await findDispatch(ticketId, id))!;
  const headers = { Location: `/api/tickets/${ticketId}/dispatches/${id}`, "Retry-After": "2" };
  return Response.json({ id, status }, { status: 202, headers });
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
