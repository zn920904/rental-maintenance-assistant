"use server";

import { redirect } from "next/navigation";
import { orNotFound, userOf } from "@/app/load";
import { answerOffer } from "@/db/dispatches";
import { OfferClosedError } from "@/domain/errors";
import { idFrom } from "@/http/input";

// The two buttons next to an offer. Anything but "accept" and "decline" is an error and not a no.
export async function answerAction(form: FormData) {
  const user = await userOf("/");
  const answer = form.get("answer");
  if (answer !== "accept" && answer !== "decline") throw new Error("no answer");
  const ended = await orNotFound(async () => {
    try {
      await answerOffer(user, idFrom(String(form.get("offerId")), "offer"), answer === "accept");
      return false;
    } catch (err) {
      if (err instanceof OfferClosedError) return true;
      throw err;
    }
  });
  redirect(ended ? "/?offer=ended" : "/");
}
