import { env } from "@/config/env";
import { photosOfTicket } from "@/db/photos";
import { getTicket } from "@/db/tickets";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";
import { Problem } from "@/http/problem";
import { photoStore } from "@/storage/store";

type Ctx = RouteContext<"/api/tickets/[ticketId]/photos">;

// The photos of a ticket, with links that work for five minutes. The storage itself is never public.
export const GET = route(async (_req, { params }: Ctx) => {
  if (!env().STAFF_PREVIEW) throw new Problem("sign_in_required", "photos need a staff account");
  const { id } = await getTicket(idFrom((await params).ticketId, "ticket"));
  const photos = await photosOfTicket(id);
  const views = photos.map(async ({ storageKey, ...photo }) => ({ ...photo, url: await photoStore().viewLink(storageKey) }));
  return Response.json({ photos: await Promise.all(views) });
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
