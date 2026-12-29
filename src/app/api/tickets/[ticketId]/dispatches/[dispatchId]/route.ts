import { signedIn } from "@/auth/signed-in";
import { requireTicket } from "@/db/access";
import { findDispatch } from "@/db/dispatches";
import { NotFoundError } from "@/domain/errors";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]/dispatches/[dispatchId]">;

// How often it is worth asking again. After the end there is nothing new.
const RETRY_AFTER: Partial<Record<string, string>> = { working: "2", waiting: "30" };

export const GET = route(async (_req, { params }: Ctx) => {
  const user = await signedIn();
  const given = await params;
  const ticketId = idFrom(given.ticketId, "ticket");
  await requireTicket(user, ticketId, "ticket:dispatch");
  const run = await findDispatch(ticketId, idFrom(given.dispatchId, "dispatch"));
  if (!run) throw new NotFoundError("dispatch");
  const after = RETRY_AFTER[run.status];
  return Response.json(run, { headers: after ? { "Retry-After": after } : {} });
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
