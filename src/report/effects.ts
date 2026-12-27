import type * as z from "zod";
import type { SafetyAnswers } from "@/domain/triage";
import { IMAGE_TYPES } from "@/domain/image";
import { Answer, Conversation, PhotoReading, ProblemBody, Reported, Started } from "./api";
import type { Pending, Problem, ReportEvent, Review } from "./machine";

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

const MAX_PHOTO_BYTES = 3_750_000;

export async function readPhoto(
  fetchImpl: Fetch, conversationId: string, { id, file }: { id: string; file: File }, signal: AbortSignal,
): Promise<ReportEvent> {
  const failed = (message: string): ReportEvent => ({ type: "PHOTO_FAILED", id, message });
  if (!IMAGE_TYPES.some((type) => type === file.type)) return failed("Please choose a JPEG, PNG or WebP photo.");
  if (file.size > MAX_PHOTO_BYTES) return failed("This photo is larger than 3.75 MB.");
  const init = { method: "POST", headers: { "content-type": file.type }, body: file, signal };
  const result = await call(fetchImpl, `/api/conversations/${conversationId}/photo-readings`, init, PhotoReading);
  if (result.ok) return { type: "PHOTO_READ", id, reading: result.data };
  if (result.code === "photo_limit") return failed("No more photos can be read in this conversation.");
  if (result.status === 415 || result.status === 422) return failed("This file cannot be read. Please choose another photo.");
  return failed("The photo could not be read right now. Please describe the problem in words.");
}

export async function sendReport(
  fetchImpl: Fetch, unitId: string, { conversationId, report, sameAs, submit }: Review, signal: AbortSignal,
): Promise<ReportEvent> {
  const body = {
    ...report,
    unitId,
    conversationId,
    clientRequestId: submit?.clientRequestId,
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
