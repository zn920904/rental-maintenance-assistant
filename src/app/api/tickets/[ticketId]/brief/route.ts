import { writeBrief } from "@/ai/brief";
import { getChatModel } from "@/ai/model";
import { signedIn } from "@/auth/signed-in";
import { requireTicket } from "@/db/access";
import { briefStore } from "@/db/briefs";
import { getTicket } from "@/db/tickets";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]/brief">;

export const GET = route(async (_req, { params }: Ctx, requestId) => {
  const user = await signedIn();
  const ticketId = idFrom((await params).ticketId, "ticket");
  await requireTicket(user, ticketId, "ticket:brief");
  // The account decides what is in the brief. A vendor cannot ask for the one of the manager.
  const audience = user.role === "manager" ? "manager" : "vendor";
  const ticket = await getTicket(ticketId);
  const result = await writeBrief(
    ticket,
    audience,
    getChatModel,
    briefStore,
    (failure) => console.warn(`[${requestId}] brief without a summary:`, failure.toLog()),
    (findings) => console.warn(`[${requestId}] guard: ${findings.join(", ")}`),
  );
  return Response.json(result);
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
