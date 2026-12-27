import { confirmVisit, visitOptions } from "@/db/visits";
import { onlyAllow, route } from "@/http/handler";
import { idFrom, readBody, VisitBody } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]/visit">;

// The booked visit, or the times that can be chosen
export const GET = route(async (_req, { params }: Ctx) =>
  Response.json(await visitOptions(idFrom((await params).ticketId, "ticket"))),
);

// Books the time that is held. 201: booked now. 200: a retry of the same request.
export const POST = route(async (req, { params }: Ctx) => {
  const ticketId = idFrom((await params).ticketId, "ticket");
  const { holdId } = await readBody(req, VisitBody);
  const { visit, created } = await confirmVisit(ticketId, holdId);
  return Response.json({ visit }, { status: created ? 201 : 200 });
});

export const { PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET", "POST");
