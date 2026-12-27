import type { SafetyAnswers } from "@/domain/triage";
import { TRIGGERS, type Trigger } from "@/domain/types";
import type { Emergency, Message, OpenTicket, PhotoReading, ReportDraft, Reported, Turn } from "./api";

// The report page as a state machine: a pure function from a state and an event to the next state.
// Every step holds exactly the data that exists in it. An event that makes no sense changes nothing.

export type Problem = { kind: "retryable" | "superseded" | "fatal"; message: string };
export type Pending = { clientMessageId: string; text: string; preview: string | null };

// A photo that will be sent with the report
export type Attached = { id: string; name: string };

type Photo =
  | { status: "none" }
  | { status: "reading"; id: string; file: File }
  | { status: "read" }
  | { status: "failed"; message: string };

export type Chat = {
  step: "chat";
  conversationId: string;
  safety: SafetyAnswers;
  messages: Message[];
  // What the tenant is typing. A photo adds its text here, so the tenant sees it before it is sent.
  draft: string;
  pending: Pending | null;
  photo: Photo;
  photos: Attached[];
  problem: Problem | null;
};

export type Review = {
  step: "review";
  conversationId: string;
  messages: Message[];
  // Not empty in an emergency
  safetyInstructions: string[];
  note: string | null;
  report: ReportDraft;
  photos: Attached[];
  // Open tickets that may be about the same problem. The tenant has to choose one, or "none".
  candidates: OpenTicket[];
  sameAs: string | null;
  // Kept after a failure, so sending the same report again cannot store it twice.
  submit: { clientRequestId: string; sending: boolean } | null;
  problem: string | null;
};

export type ReportState =
  | { step: "safety"; answers: Partial<SafetyAnswers>; problem: string | null }
  | { step: "starting"; answers: SafetyAnswers }
  | Chat
  | Review
  | { step: "done"; result: Reported };

export type ReportEvent =
  | { type: "ANSWER"; trigger: Trigger; value: boolean }
  | { type: "START" }
  | { type: "STARTED"; conversationId: string; emergency: Emergency | null }
  | { type: "START_FAILED"; message: string }
  | { type: "TYPE"; text: string }
  | { type: "SEND"; clientMessageId: string; quickReply?: string }
  | { type: "PREVIEW"; text: string | null }
  | { type: "TURN_OK"; messageId: string; turn: Turn }
  | { type: "TURN_FAILED"; problem: Problem }
  | { type: "RETRY" }
  | { type: "RELOADED"; status: "open" | "reported"; messages: Message[] }
  | { type: "RELOAD_FAILED"; message: string }
  | { type: "PHOTO_CHOSEN"; id: string; file: File }
  | { type: "PHOTO_READ"; id: string; stored: Attached; reading: PhotoReading }
  | { type: "PHOTO_FAILED"; id: string; stored?: Attached; message: string }
  | { type: "REMOVE_PHOTO"; id: string }
  | { type: "USE_FORM" }
  | { type: "EDIT"; change: Partial<Pick<ReportDraft, "category" | "room" | "description">> }
  | { type: "CHOOSE"; sameAs: string }
  | { type: "BACK" }
  | { type: "SUBMIT"; clientRequestId: string }
  | { type: "REPORTED"; result: Reported }
  | { type: "POSSIBLE_DUPLICATE"; openTickets: OpenTicket[] }
  | { type: "REPORT_FAILED"; message: string; ticketClosed?: boolean }
  | { type: "RESET" };

export const INITIAL: ReportState = { step: "safety", answers: {}, problem: null };
const NO_PHOTO: Photo = { status: "none" };
const NOT_ADDED: Photo = { status: "failed", message: "Your message went first, so the photo was not added. Please choose it again." };

export const allAnswered = (answers: Partial<SafetyAnswers>): answers is SafetyAnswers =>
  TRIGGERS.every((trigger) => answers[trigger] !== undefined);

export const canSubmit = ({ report, candidates, sameAs, submit }: Review) =>
  report.category !== null &&
  report.description.trim() !== "" &&
  (candidates.length === 0 || sameAs !== null) &&
  !submit?.sending;

export function next(state: ReportState, event: ReportEvent): ReportState {
  if (event.type === "RESET") return INITIAL;
  switch (state.step) {
    case "safety":
      if (event.type === "ANSWER") {
        return { ...state, answers: { ...state.answers, [event.trigger]: event.value } };
      }
      if (event.type === "START" && allAnswered(state.answers)) return { step: "starting", answers: state.answers };
      return state;
    case "starting":
      if (event.type === "START_FAILED") return { step: "safety", answers: state.answers, problem: event.message };
      if (event.type === "STARTED") return started(state.answers, event);
      return state;
    case "chat":
      return inChat(state, event);
    case "review":
      return inReview(state, event);
    case "done":
      return state;
  }
}

function started(safety: SafetyAnswers, event: Extract<ReportEvent, { type: "STARTED" }>): ReportState {
  const chat: Chat = {
    step: "chat",
    conversationId: event.conversationId,
    safety,
    messages: [],
    draft: "",
    pending: null,
    photo: NO_PHOTO,
    photos: [],
    problem: null,
  };
  return event.emergency ? emergencyReview(chat, event.emergency) : chat;
}

function inChat(state: Chat, event: ReportEvent): ReportState {
  const { pending, photo, problem } = state;
  switch (event.type) {
    case "TYPE":
      return { ...state, draft: event.text };
    case "SEND": {
      const text = (event.quickReply ?? state.draft).trim();
      // One message at a time, like the server. A problem has to be solved first.
      if (!text || pending || problem) return state;
      return {
        ...state,
        pending: { clientMessageId: event.clientMessageId, text, preview: null },
        draft: event.quickReply ? state.draft : "",
        // A message can be urgent, so it does not wait for a photo.
        photo: photo.status === "reading" ? NOT_ADDED : NO_PHOTO,
      };
    }
    case "PREVIEW":
      return pending && !problem ? { ...state, pending: { ...pending, preview: event.text } } : state;
    case "TURN_OK": {
      if (!pending || problem) return state;
      const messages: Message[] = [
        ...state.messages,
        { id: pending.clientMessageId, role: "tenant", text: pending.text, turn: null },
        { id: event.messageId, role: "assistant", text: "", turn: event.turn },
      ];
      return settle({ ...state, messages, pending: null });
    }
    case "TURN_FAILED":
      if (!pending || problem) return state;
      if (event.problem.kind === "superseded") {
        // This message will not be answered. Its text goes back to the tenant.
        return { ...state, pending: null, draft: join(pending.text, state.draft), problem: event.problem };
      }
      // Kept, so the same message is sent again and not a second one.
      return { ...state, pending: { ...pending, preview: null }, problem: event.problem };
    case "RETRY":
      return problem?.kind === "retryable" ? { ...state, problem: null } : state;
    case "RELOADED":
      // Only if it was asked for. A late one must not remove a message that is on its way.
      if (problem?.kind !== "superseded") return state;
      if (event.status === "reported") {
        return { ...state, messages: event.messages, problem: { kind: "fatal", message: "This report was already sent." } };
      }
      return settle({ ...state, messages: event.messages, problem: null });
    case "RELOAD_FAILED":
      if (problem?.kind !== "superseded") return state;
      return { ...state, problem: { kind: "fatal", message: event.message } };
    case "PHOTO_CHOSEN":
      if (pending || problem) return state;
      return { ...state, photo: { status: "reading", id: event.id, file: event.file } };
    case "PHOTO_READ": {
      // A slow answer about a photo that was replaced
      if (photo.status !== "reading" || photo.id !== event.id) return state;
      const { readable, draftText, emergency } = event.reading;
      const draft = join(state.draft, draftText ?? "");
      const photos = [...state.photos, event.stored];
      if (emergency) return emergencyReview({ ...state, draft, photos }, emergency);
      if (draftText) return { ...state, draft, photos, photo: { status: "read" } };
      const message = readable
        ? "The photo was added, but nothing broken was recognized. Please describe the problem in words."
        : "The photo was added, but it is hard to read. Take another one, or describe the problem in words.";
      return { ...state, photos, photo: { status: "failed", message } };
    }
    case "PHOTO_FAILED":
      if (photo.status !== "reading" || photo.id !== event.id) return state;
      return {
        ...state,
        // Stored but not read: the repair team can still see it.
        photos: event.stored ? [...state.photos, event.stored] : state.photos,
        photo: { status: "failed", message: event.message },
      };
    case "REMOVE_PHOTO":
      return withoutPhoto(state, event.id);
    case "USE_FORM":
      return review(state, { category: null, room: null, description: words(state), safety: state.safety });
    default:
      return state;
  }
}

function inReview(state: Review, event: ReportEvent): ReportState {
  const sending = state.submit?.sending ?? false;
  switch (event.type) {
    case "EDIT": {
      if (sending) return state;
      const report = { ...state.report, ...event.change };
      const edited = { ...state, report, submit: null, problem: null };
      // The tickets were found for the old trade.
      return report.category === state.report.category ? edited : { ...edited, candidates: [], sameAs: null };
    }
    case "REMOVE_PHOTO":
      return sending ? state : withoutPhoto(state, event.id, { submit: null });
    case "CHOOSE":
      return sending || state.candidates.length === 0 ? state : { ...state, sameAs: event.sameAs, submit: null, problem: null };
    case "BACK": {
      // In an emergency there is nothing left to discuss.
      if (sending || state.safetyInstructions.length > 0) return state;
      const { conversationId, messages, photos, report } = state;
      return {
        step: "chat", conversationId, messages, photos, safety: report.safety,
        draft: "", pending: null, photo: NO_PHOTO, problem: null,
      };
    }
    case "SUBMIT":
      if (!canSubmit(state)) return state;
      return {
        ...state,
        problem: null,
        // An unchanged report keeps its id. An edited one lost it above.
        submit: { clientRequestId: state.submit?.clientRequestId ?? event.clientRequestId, sending: true },
      };
    case "REPORTED":
      return sending ? { step: "done", result: event.result } : state;
    case "POSSIBLE_DUPLICATE":
      return sending ? { ...state, candidates: event.openTickets, sameAs: null, submit: null } : state;
    case "REPORT_FAILED": {
      if (!state.submit?.sending) return state;
      const failed = { ...state, submit: { ...state.submit, sending: false }, problem: event.message };
      return event.ticketClosed ? { ...failed, candidates: [], sameAs: null, submit: null } : failed;
    }
    default:
      return state;
  }
}

// Goes where the last answer leads, after a new answer and after a reload alike.
function settle(chat: Chat): ReportState {
  const turn = chat.messages.at(-1)?.turn;
  switch (turn?.kind) {
    case "draft": {
      const { relatedTicket: related, message, report } = turn;
      return { ...review(chat, report), note: message, candidates: related?.status === "open" ? [related] : [] };
    }
    case "form":
      return { ...review(chat, turn.report), note: "Please fill in the rest." };
    case "emergency":
      return { ...review(chat, turn.report), safetyInstructions: turn.safetyInstructions };
    default:
      return chat;
  }
}

function review({ conversationId, messages, photos }: Chat, report: ReportDraft): Review {
  return {
    step: "review", conversationId, messages, photos, report,
    safetyInstructions: [], note: null, candidates: [], sameAs: null, submit: null, problem: null,
  };
}

const emergencyReview = (chat: Chat, { category, safety, safetyInstructions }: Emergency): Review => ({
  ...review(chat, { category, room: null, description: words(chat), safety }),
  safetyInstructions,
});

function withoutPhoto<S extends Chat | Review>(state: S, id: string, change: Partial<S> = {}): S {
  const photos = state.photos.filter((photo) => photo.id !== id);
  return photos.length === state.photos.length ? state : { ...state, ...change, photos };
}

const join = (...texts: string[]) => texts.map((t) => t.trim()).filter(Boolean).join("\n");

// Everything the tenant wrote, including what was not sent yet.
const words = ({ messages, pending, draft }: Chat) =>
  join(...messages.filter((m) => m.role === "tenant").map((m) => m.text), pending?.text ?? "", draft);
