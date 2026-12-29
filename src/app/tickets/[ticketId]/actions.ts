"use server";

import { redirect } from "next/navigation";
import { orNotFound, userOf } from "@/app/load";
import { requireConversation, requireTicket } from "@/db/access";
import { requestDispatch } from "@/db/dispatches";
import { shareConversation, stopSharing } from "@/db/shares";
import { AlreadyBookedError, NotShareableError, TicketClosedError } from "@/domain/errors";
import { DispatchBody, idFrom } from "@/http/input";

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

// A manager looks for a company. The page shows how it goes.
export async function dispatchAction(form: FormData) {
  const ticketId = await orNotFound(async () => idFrom(String(form.get("ticketId")), "ticket"));
  const back = `/tickets/${ticketId}`;
  const user = await userOf(back);
  await orNotFound(() => requireTicket(user, ticketId, "ticket:dispatch"));
  const { clientRequestId } = DispatchBody.parse({ clientRequestId: form.get("clientRequestId") });
  await requestDispatch(ticketId, clientRequestId, user.id).catch((err) => {
    // Closed or booked a moment ago. The page says so.
    if (!(err instanceof TicketClosedError || err instanceof AlreadyBookedError)) throw err;
  });
  redirect(back);
}

const ownConversation = (form: FormData) =>
  orNotFound(async () => {
    const back = `/tickets/${idFrom(String(form.get("ticketId")), "ticket")}`;
    const id = idFrom(String(form.get("conversationId")), "conversation");
    await requireConversation(await userOf(back), id, "conversation:share");
    return { id, back };
  });
