import { signedIn } from "@/auth/signed-in";
import { holdVisit } from "@/db/visits";
import { requireTicket } from "@/db/access";
import { onlyAllow, route } from "@/http/handler";
import { HoldBody, idFrom, readBody } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]/visit/hold">;

// Sets the one time that is held for this ticket. Sending it again only extends the hold.
export const PUT = route(async (req, { params }: Ctx) => {
  const user = await signedIn();
  const ticketId = idFrom((await params).ticketId, "ticket");
  await requireTicket(user, ticketId, ["tenant", "manager"]);
  const { startsAt } = await readBody(req, HoldBody);
  return Response.json({ hold: await holdVisit(ticketId, startsAt) });
});

export const { GET, POST, PATCH, DELETE, OPTIONS } = onlyAllow("PUT");
