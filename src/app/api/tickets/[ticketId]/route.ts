import { closeTicket, getTicket } from "@/db/tickets";
import { onlyAllow, route } from "@/http/handler";
import { CloseTicketBody, readBody, ticketIdFrom } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]">;

export const GET = route(async (_req, ctx: Ctx) =>
  Response.json(await getTicket(ticketIdFrom((await ctx.params).ticketId))),
);

// Closes a ticket. Repeating the same request changes nothing.
export const PATCH = route(async (req, ctx: Ctx) => {
  const ticketId = ticketIdFrom((await ctx.params).ticketId);
  const { status } = await readBody(req, CloseTicketBody);
  return Response.json(await closeTicket(ticketId, status));
});

export const { POST, PUT, DELETE, OPTIONS } = onlyAllow("GET", "PATCH");
