import { call, isSignedOut, post, send, SIGNED_OUT, UNAVAILABLE, type Failure, type Fetch } from "@/browser/request";
import { Booked, Held, Options } from "./api";
import type { VisitEvent } from "./machine";

// The requests about a visit. Every answer, also a refusal, becomes an event.

const place = (ticketId: string) => `/api/tickets/${ticketId}/visit`;

export async function loadTimes(fetchImpl: Fetch, ticketId: string, signal: AbortSignal): Promise<VisitEvent> {
  const result = await call(fetchImpl, place(ticketId), { signal }, Options);
  return result.ok ? { type: "LOADED", options: result.data } : refusal(result, "The times could not be loaded.");
}

export async function holdTime(
  fetchImpl: Fetch, ticketId: string, startsAt: string, signal: AbortSignal,
): Promise<VisitEvent> {
  const result = await call(fetchImpl, `${place(ticketId)}/hold`, send("PUT", { startsAt }, signal), Held);
  return result.ok ? { type: "HELD", hold: result.data.hold } : refusal(result, UNAVAILABLE);
}

export async function confirmTime(
  fetchImpl: Fetch, ticketId: string, holdId: string, signal: AbortSignal,
): Promise<VisitEvent> {
  const result = await call(fetchImpl, place(ticketId), post({ holdId }, signal), Booked);
  if (result.ok) return { type: "BOOKED", visit: result.data.visit };
  return refusal(result, `${UNAVAILABLE} The visit was not confirmed. Please try again.`);
}

function refusal(failure: Failure, message: string): VisitEvent {
  const { status, code } = failure;
  if (isSignedOut(failure)) return { type: "FAILED", message: SIGNED_OUT };
  switch (code) {
    case "window_taken":
      return { type: "TAKEN" };
    case "window_not_offered":
      return { type: "OUTDATED", notice: "That time is no longer on offer. Please choose another one." };
    case "hold_expired":
      return { type: "OUTDATED", notice: "That time is not held for you any more. Please choose again." };
    // Booked in another window. Loading again shows the visit.
    case "already_booked":
      return { type: "OUTDATED", notice: null };
    case "ticket_closed":
      return { type: "STOPPED", message: "This ticket was closed, so it needs no visit." };
  }
  if (status >= 400 && status < 500 && status !== 429) {
    return { type: "STOPPED", message: "A time cannot be chosen here. Your report is safe, and we will arrange the visit with you." };
  }
  return { type: "FAILED", message };
}
