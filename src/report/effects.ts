import type * as z from "zod";
import type { SafetyAnswers } from "@/domain/triage";
import { Answer, Conversation, PhotoPlace, PhotoReading, ProblemBody, Reported, Started, StoredPhoto } from "./api";
import type { Pending, Problem, ReportEvent, Review } from "./machine";
import { preparePhoto, type PreparedPhoto } from "./prepare-photo";

// Everything that talks to the server. An effect never throws: it returns the next event.

type Fetch = typeof fetch;

const UNAVAILABLE = "The service cannot be reached right now.";
const json = { "content-type": "application/json" };
const post = (body: unknown, signal: AbortSignal): RequestInit => ({
  method: "POST",
  headers: json,
  body: JSON.stringify(body),
  signal,
});

type Failure = { status: number; code: string; openTickets?: z.infer<typeof ProblemBody>["openTickets"] };
type Result<T> = { ok: true; data: T } | ({ ok: false } & Failure);
const NO_ANSWER: Failure = { status: 0, code: "" };

async function call<S extends z.ZodType>(
  fetchImpl: Fetch, url: string, init: RequestInit, schema: S,
): Promise<Result<z.infer<S>>> {
  try {
    const res = await fetchImpl(url, init);
    if (!res.ok) return { ok: false, ...(await failureOf(res)) };
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, ...NO_ANSWER };
  } catch {
    return { ok: false, ...NO_ANSWER };
  }
}

async function failureOf(res: Response): Promise<Failure> {
  const parsed = ProblemBody.safeParse(await res.json().catch(() => null));
  const { type: code, openTickets } = parsed.success ? parsed.data : { type: "", openTickets: undefined };
  return { status: res.status, code, openTickets };
}

export async function startConversation(
  fetchImpl: Fetch, unitId: string, safety: SafetyAnswers, signal: AbortSignal,
): Promise<ReportEvent> {
  const result = await call(fetchImpl, "/api/conversations", post({ unitId, safety }, signal), Started);
  if (!result.ok) return { type: "START_FAILED", message: UNAVAILABLE };
  return { type: "STARTED", conversationId: result.data.id, emergency: result.data.emergency };
}

// Together longer than the server lets one answer take, so a slow answer is not called a failure.
export const RESEND_DELAYS = [1000, 2000, 4000, 8000, 8000];

export async function sendMessage(
  fetchImpl: Fetch,
  conversationId: string,
  { clientMessageId, text }: Pending,
  { signal, onText, delays = RESEND_DELAYS }: {
    signal: AbortSignal;
    onText: (text: string | null) => void;
    delays?: number[];
  },
): Promise<ReportEvent> {
  const url = `/api/conversations/${conversationId}/turns/stream`;
  for (const delay of [...delays, null]) {
    const answer = await readAnswer(fetchImpl, url, post({ clientMessageId, text }, signal), onText);
    if ("type" in answer) return answer;
    // The message is being answered already, for example after a lost connection. The server
    // stores the answer, so asking again with the same id costs nothing.
    if (answer.code !== "turn_running") return { type: "TURN_FAILED", problem: problemOf(answer) };
    if (delay === null || !(await pause(delay, signal))) break;
  }
  return { type: "TURN_FAILED", problem: { kind: "retryable", message: "The assistant is still working on your message." } };
}

async function readAnswer(
  fetchImpl: Fetch, url: string, init: RequestInit, onText: (text: string | null) => void,
): Promise<ReportEvent | Failure> {
  try {
    const res = await fetchImpl(url, init);
    if (!res.ok || !res.body) return await failureOf(res);
    for await (const { event, data } of eventsOf(res.body)) {
      if (event === "partial") onText(String((data as { message?: unknown }).message ?? ""));
      if (event === "reset") onText(null);
      if (event === "error") return await failureOf(Response.json(data, { status: (data as Failure).status }));
      if (event === "final") {
        const answer = Answer.safeParse(data);
        return answer.success ? { type: "TURN_OK", ...answer.data } : NO_ANSWER;
      }
    }
  } catch {
    // no network, or the connection was lost in the middle
  }
  return NO_ANSWER;
}

// Server-sent events. A frame ends with an empty line and may arrive in several pieces.
async function* eventsOf(body: ReadableStream<Uint8Array>) {
  const reader = body.pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>).getReader();
  let rest = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) return;
    const frames = (rest + value).split("\n\n");
    rest = frames.pop() ?? "";
    for (const frame of frames) {
      const [event, data] = frame.split("\n");
      yield { event: event.replace("event: ", ""), data: JSON.parse(data.replace("data: ", "")) as unknown };
    }
  }
}

function problemOf({ status, code }: Failure): Problem {
  if (code === "turn_superseded") return { kind: "superseded", message: "This conversation continued in another window." };
  if (code === "conversation_closed") return { kind: "fatal", message: "This report was already sent." };
  // Sending the same request again cannot help.
  if (status >= 400 && status < 500 && status !== 429) return { kind: "fatal", message: "The assistant cannot continue." };
  return { kind: "retryable", message: UNAVAILABLE };
}

// false if the page moved on in the meantime
function pause(ms: number, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => resolve(true), ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function reload(fetchImpl: Fetch, conversationId: string, signal: AbortSignal): Promise<ReportEvent> {
  const result = await call(fetchImpl, `/api/conversations/${conversationId}`, { signal }, Conversation);
  if (!result.ok) return { type: "RELOAD_FAILED", message: "The conversation could not be loaded." };
  return { type: "RELOADED", ...result.data };
}

// Prepares a photo, sends it straight to the storage and has it read.
export async function addPhoto(
  fetchImpl: Fetch,
  conversationId: string,
  { id, file }: { id: string; file: File },
  signal: AbortSignal,
  prepare: (file: File) => Promise<PreparedPhoto | null> = preparePhoto,
): Promise<ReportEvent> {
  const failed = (message: string): ReportEvent => ({ type: "PHOTO_FAILED", id, message });
  const notSent = failed("The photo could not be sent. Please try again, or describe the problem in words.");
  const photo = await prepare(file);
  if (!photo) return failed("This photo cannot be opened here. Please choose a JPEG, PNG or WebP photo.");

  const photos = `/api/conversations/${conversationId}/photos`;
  const { type, width, height, data } = photo;
  const place = await call(fetchImpl, photos, post({ type, width, height, bytes: data.size }, signal), PhotoPlace);
  if (!place.ok) return place.code === "photo_limit" ? failed("No more photos can be added.") : notSent;

  const { url, method, headers } = place.data.upload;
  const sent = await fetchImpl(url, { method, headers, body: data, signal }).catch(() => null);
  if (!sent?.ok) return notSent;
  const checked = await call(fetchImpl, `${photos}/${place.data.id}/complete`, { method: "POST", signal }, StoredPhoto);
  if (!checked.ok) return notSent;

  const stored = { id: checked.data.id, name: file.name };
  const reading = await call(fetchImpl, `${photos}/${stored.id}/reading`, { method: "POST", signal }, PhotoReading);
  if (reading.ok) return { type: "PHOTO_READ", id, stored, reading: reading.data };
  const message = "The photo was added, but it could not be read. Please describe the problem in words.";
  return { type: "PHOTO_FAILED", id, stored, message };
}

export async function sendReport(
  fetchImpl: Fetch, unitId: string, { conversationId, report, photos, sameAs, submit }: Review, signal: AbortSignal,
): Promise<ReportEvent> {
  const body = {
    ...report,
    unitId,
    conversationId,
    clientRequestId: submit?.clientRequestId,
    photoIds: photos.map((photo) => photo.id),
    sameAs: sameAs ?? undefined,
  };
  const result = await call(fetchImpl, "/api/reports", post(body, signal), Reported);
  if (result.ok) return { type: "REPORTED", result: result.data };
  if (result.code === "possible_duplicate" && result.openTickets?.length) {
    return { type: "POSSIBLE_DUPLICATE", openTickets: result.openTickets };
  }
  if (result.code === "ticket_closed") {
    return { type: "REPORT_FAILED", message: "That ticket was closed a moment ago. Send the report again.", ticketClosed: true };
  }
  if (result.status === 422) return { type: "REPORT_FAILED", message: "Please check the form. A field is missing or too long." };
  return { type: "REPORT_FAILED", message: `${UNAVAILABLE} Your report was not confirmed. Please send it again.` };
}
