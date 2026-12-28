import { signedIn } from "@/auth/signed-in";
import { closeTicket, getTicket } from "@/db/tickets";
import { requireTicket } from "@/db/access";
import { ticketFor } from "@/domain/ticket-view";
import { onlyAllow, route } from "@/http/handler";
import { CloseTicketBody, readBody, idFrom } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]">;

export const GET = route(async (_req, ctx: Ctx) => {
  const user = await signedIn();
  const ticketId = idFrom((await ctx.params).ticketId, "ticket");
  await requireTicket(user, ticketId, ["tenant", "manager"]);
  return Response.json(ticketFor(user, await getTicket(ticketId)));
});

// A manager closes a ticket. Repeating the same request changes nothing.
export const PATCH = route(async (req, ctx: Ctx) => {
  const user = await signedIn();
  const ticketId = idFrom((await ctx.params).ticketId, "ticket");
  await requireTicket(user, ticketId, ["manager"]);
  const { status } = await readBody(req, CloseTicketBody);
  return Response.json(ticketFor(user, await closeTicket(ticketId, status)));
});

export const { POST, PUT, DELETE, OPTIONS } = onlyAllow("GET", "PATCH");
