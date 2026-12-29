import { signedIn } from "@/auth/signed-in";
import { answerOffer, requireOffer } from "@/db/dispatches";
import { onlyAllow, route } from "@/http/handler";
import { idFrom, OfferAnswerBody, readBody } from "@/http/input";

type Ctx = RouteContext<"/api/offers/[offerId]/answer">;

// Yes or no. PUT, because the same answer again changes nothing.
export const PUT = route(async (req, { params }: Ctx) => {
  const user = await signedIn();
  const offerId = idFrom((await params).offerId, "offer");
  await requireOffer(user, offerId);
  const { accept } = await readBody(req, OfferAnswerBody);
  return Response.json(await answerOffer(user, offerId, accept));
});

export const { GET, POST, PATCH, DELETE, OPTIONS } = onlyAllow("PUT");
