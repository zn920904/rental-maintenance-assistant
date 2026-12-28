"use server";

import { redirect } from "next/navigation";
import { orNotFound, userOf } from "@/app/load";
import { requireConversation } from "@/db/access";
import { shareConversation, stopSharing } from "@/db/shares";
import { NotShareableError } from "@/domain/errors";
import { idFrom } from "@/http/input";

// The buttons of the author. The ids come from the form, so they are checked like any request.
export async function shareAction(form: FormData) {
  const { id, back } = await ownConversation(form);
  await shareConversation(id).catch((err) => {
    // Closed a moment ago. The page says so.
    if (!(err instanceof NotShareableError)) throw err;
  });
  redirect(back);
}

export async function stopSharingAction(form: FormData) {
  const { id, back } = await ownConversation(form);
  await stopSharing(id);
  redirect(back);
}

const ownConversation = (form: FormData) =>
  orNotFound(async () => {
    const back = `/tickets/${idFrom(String(form.get("ticketId")), "ticket")}`;
    const id = idFrom(String(form.get("conversationId")), "conversation");
    await requireConversation(await userOf(back), id, "conversation:share");
    return { id, back };
  });
