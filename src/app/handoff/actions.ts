"use server";

import { AuthError } from "next-auth";
import { redirect } from "next/navigation";
import { signIn } from "@/auth";
import { findHandoff } from "@/db/handoffs";
import { isToken, pathOf } from "@/handoff/links";
import { describeForLog } from "@/http/handler";

// The click on "Continue". Next.js accepts it only from a page of this app.
export async function continueAction(form: FormData) {
  const token = form.get("token");
  if (!isToken(token)) redirect("/handoff");
  let goal = pathOf(token); // back to the page, which looks again and says what is wrong
  try {
    const handoff = await findHandoff(token);
    if (handoff.state === "ready") {
      // Chosen by the server from what the portal said. The link has no word in it.
      const home = handoff.unitId ? `/report/${handoff.unitId}` : "/";
      // Without redirectTo, Auth.js would remember the address of this page, with the token.
      await signIn("handoff", { token, redirect: false, redirectTo: home });
      goal = home;
    }
  } catch (err) {
    // Refused because somebody else was faster, or the database is down. The page will tell.
    if (!(err instanceof AuthError)) console.error("hand-off failed:", describeForLog(err));
  }
  redirect(goal);
}
