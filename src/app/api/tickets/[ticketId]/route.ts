import { closeTicket, getTicket } from "@/db/tickets";
import { onlyAllow, route } from "@/http/handler";
import { CloseTicketBody, readBody, idFrom } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]">;

export const GET = route(async (_req, ctx: Ctx) =>
  Response.json(await getTicket(idFrom((await ctx.params).ticketId, "ticket"))),
);

// Closes a ticket. Repeating the same request changes nothing.
export const PATCH = route(async (req, ctx: Ctx) => {
  const ticketId = idFrom((await ctx.params).ticketId, "ticket");
  const { status } = await readBody(req, CloseTicketBody);
  return Response.json(await closeTicket(ticketId, status));
});

export const { POST, PUT, DELETE, OPTIONS } = onlyAllow("GET", "PATCH");
