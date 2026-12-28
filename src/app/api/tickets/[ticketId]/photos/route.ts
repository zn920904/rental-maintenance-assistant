import { signedIn } from "@/auth/signed-in";
import { requireTicket } from "@/db/access";
import { photosOfTicket } from "@/db/photos";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";
import { photoStore } from "@/storage/store";

type Ctx = RouteContext<"/api/tickets/[ticketId]/photos">;

// The photos of a ticket, with links that work for five minutes. The storage itself is never public.
export const GET = route(async (_req, { params }: Ctx) => {
  const user = await signedIn();
  const ticketId = idFrom((await params).ticketId, "ticket");
  await requireTicket(user, ticketId, ["manager", "vendor"]);
  const photos = await photosOfTicket(ticketId);
  const views = photos.map(async ({ storageKey, ...photo }) => ({ ...photo, url: await photoStore().viewLink(storageKey) }));
  return Response.json({ photos: await Promise.all(views) });
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
