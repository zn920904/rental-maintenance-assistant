import { describe, expect, test } from "vitest";
import type { Message, Turn } from "@/report/api";
import { canSubmit, INITIAL, next, type Chat, type ReportEvent, type ReportState, type Review } from "@/report/machine";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const GAS = { category: "gas" as const, safetyInstructions: ["Leave the home now."], safety: { ...SAFE, gas_smell: true } };
const REPORT = { category: "plumbing" as const, room: "kitchen" as const, description: "The tap drips", safety: SAFE };
const OPEN = { id: "t1", status: "open" as const, openedAt: "2026-12-20T10:00:00Z" };
const QUESTION: Turn = { kind: "question", message: "Which room?", quickReplies: ["Kitchen"] };
const draft = (relatedTicket: typeof OPEN | null = null): Turn => ({ kind: "draft", message: "Is this right?", relatedTicket, report: REPORT });
const EMERGENCY: Turn = { kind: "emergency", safetyInstructions: ["Leave the home now."], report: { ...REPORT, category: "gas" } };
const RESULT = { safetyInstructions: [], ticket: { id: "t1", severity: "routine" as const, deadlines: [] } };
const READING = { readable: true, draftText: "Water under the sink.", emergency: null };
const STORED = { id: "s1", name: "leak.jpg" };
const file = new File(["x"], "leak.jpg", { type: "image/jpeg" });

const after = (state: ReportState, ...events: ReportEvent[]) => events.reduce(next, state);
const send: ReportEvent = { type: "SEND", clientMessageId: "m1" };
const ok = (turn: Turn): ReportEvent => ({ type: "TURN_OK", messageId: "a1", turn });
const failed = (kind: "retryable" | "superseded" | "fatal"): ReportEvent => ({ type: "TURN_FAILED", problem: { kind, message: kind } });
const said = (role: Message["role"], text: string, turn: Turn | null = null): Message => ({ id: text, role, text, turn });

const STARTING: ReportState = { step: "starting", answers: SAFE };
const CHAT = next(STARTING, { type: "STARTED", conversationId: "c1", emergency: null }) as Chat;
const WAITING = after(CHAT, { type: "TYPE", text: "The tap drips" }, send) as Chat;
const READING_PHOTO = after(CHAT, { type: "PHOTO_CHOSEN", id: "p1", file }) as Chat;
const REVIEW = next(WAITING, ok(draft())) as Review;
const CHOICE = next(WAITING, ok(draft(OPEN))) as Review;
const SENDING = next(REVIEW, { type: "SUBMIT", clientRequestId: "r1" }) as Review;
const URGENT = next(STARTING, { type: "STARTED", conversationId: "c1", emergency: GAS }) as Review;

// Every kind of state the page can show, and every event.
const STATES: Record<string, ReportState> = {
  safety: INITIAL,
  "safety, answered": { step: "safety", answers: SAFE, problem: null },
  starting: STARTING,
  chat: CHAT,
  "chat, typed": next(CHAT, { type: "TYPE", text: "The tap drips" }),
  "chat, waiting": WAITING,
  "chat, with photo": { ...CHAT, photos: [STORED] },
  "chat, reading photo": READING_PHOTO,
  "chat, retryable": next(WAITING, failed("retryable")),
  "chat, superseded": next(WAITING, failed("superseded")),
  "chat, fatal": next(WAITING, failed("fatal")),
  review: REVIEW,
  "review, choice": CHOICE,
  "review, with photo": { ...REVIEW, photos: [STORED] },
  "review, sending": SENDING,
  "review, failed": next(SENDING, { type: "REPORT_FAILED", message: "x" }),
  "review, emergency": URGENT,
  done: { step: "done", result: RESULT },
};
const EVENTS: [string, ReportEvent][] = [
  ["ANSWER", { type: "ANSWER", trigger: "flooding", value: true }],
  ["START", { type: "START" }],
  ["STARTED", { type: "STARTED", conversationId: "c1", emergency: null }],
  ["STARTED (emergency)", { type: "STARTED", conversationId: "c1", emergency: GAS }],
  ["START_FAILED", { type: "START_FAILED", message: "x" }],
  ["TYPE", { type: "TYPE", text: "new" }],
  ["SEND", send],
  ["SEND (quick reply)", { type: "SEND", clientMessageId: "m2", quickReply: "Kitchen" }],
  ["PREVIEW", { type: "PREVIEW", text: "Which" }],
  ["TURN_OK (question)", ok(QUESTION)],
  ["TURN_OK (draft)", ok(draft())],
  ["TURN_OK (draft, open ticket)", ok(draft(OPEN))],
  ["TURN_OK (form)", ok({ kind: "form", report: REPORT })],
  ["TURN_OK (emergency)", ok(EMERGENCY)],
  ["TURN_FAILED (retryable)", failed("retryable")],
  ["TURN_FAILED (superseded)", failed("superseded")],
  ["TURN_FAILED (fatal)", failed("fatal")],
  ["RETRY", { type: "RETRY" }],
  ["RELOADED", { type: "RELOADED", status: "open", messages: [] }],
  ["RELOADED (reported)", { type: "RELOADED", status: "reported", messages: [] }],
  ["RELOAD_FAILED", { type: "RELOAD_FAILED", message: "x" }],
  ["PHOTO_CHOSEN", { type: "PHOTO_CHOSEN", id: "p2", file }],
  ["PHOTO_READ", { type: "PHOTO_READ", id: "p1", stored: STORED, reading: READING }],
  ["PHOTO_READ (emergency)", { type: "PHOTO_READ", id: "p1", stored: STORED, reading: { ...READING, emergency: GAS } }],
  ["PHOTO_FAILED", { type: "PHOTO_FAILED", id: "p1", message: "x" }],
  ["REMOVE_PHOTO", { type: "REMOVE_PHOTO", id: "s1" }],
  ["USE_FORM", { type: "USE_FORM" }],
  ["EDIT", { type: "EDIT", change: { room: "bathroom" } }],
  ["CHOOSE", { type: "CHOOSE", sameAs: "none" }],
  ["BACK", { type: "BACK" }],
  ["SUBMIT", { type: "SUBMIT", clientRequestId: "r2" }],
  ["REPORTED", { type: "REPORTED", result: RESULT }],
  ["POSSIBLE_DUPLICATE", { type: "POSSIBLE_DUPLICATE", openTickets: [OPEN] }],
  ["REPORT_FAILED", { type: "REPORT_FAILED", message: "x" }],
  ["RESET", { type: "RESET" }],
];

function nameOf(state: ReportState): string {
  if (state.step === "chat") {
    if (state.problem) return `chat, ${state.problem.kind}`;
    if (state.pending) return "chat, waiting";
    return state.photo.status === "reading" ? "chat, reading photo" : "chat";
  }
  if (state.step === "review") {
    if (state.submit?.sending) return "review, sending";
    if (state.safetyInstructions.length > 0) return "review, emergency";
    return state.candidates.length > 0 ? "review, choice" : "review";
  }
  return state.step;
}

// Every arrow of the machine in one reviewed file, so a new or a lost one shows up as a diff.
test("the table of all transitions", async () => {
  const rows = Object.entries(STATES).map(([name, state]) => {
    const arrows = EVENTS.filter(([, event]) => next(state, event) !== state);
    return `## ${name}\n\n${arrows.map(([label, event]) => `- ${label} -> ${nameOf(next(state, event))}`).join("\n")}\n`;
  });
  await expect(`# Transitions of the report page\n\n${rows.join("\n")}`).toMatchFileSnapshot("./report-transitions.md");
});

describe("before the conversation", () => {
  test("starts only after all five answers, and yes is kept", () => {
    const four = { step: "safety" as const, answers: { ...SAFE, flooding: undefined }, problem: null };
    expect(next(four, { type: "START" })).toBe(four);
    expect(after(four, { type: "ANSWER", trigger: "flooding", value: true }, { type: "START" })).toEqual({
      step: "starting",
      answers: { ...SAFE, flooding: true },
    });
  });

  test("a failed start keeps the answers", () => {
    expect(next(STARTING, { type: "START_FAILED", message: "down" })).toEqual({ step: "safety", answers: SAFE, problem: "down" });
  });

  test("a dangerous answer leads straight to the advice", () => {
    expect(URGENT).toMatchObject({ step: "review", safetyInstructions: GAS.safetyInstructions, report: { category: "gas", safety: GAS.safety } });
  });
});

describe("the conversation", () => {
  test("a question stays in the chat, with both messages", () => {
    const chat = next(WAITING, ok(QUESTION)) as Chat;
    expect(chat.messages.map((m) => [m.role, m.text])).toEqual([["tenant", "The tap drips"], ["assistant", ""]]);
    expect(chat).toMatchObject({ step: "chat", pending: null });
  });

  test("a failure keeps the message and its id, so trying again cannot send a second one", () => {
    const broken = after(WAITING, { type: "PREVIEW", text: "Whi" }, failed("retryable")) as Chat;
    expect(broken.pending).toEqual({ clientMessageId: "m1", text: "The tap drips", preview: null });
    expect(next(broken, { type: "SEND", clientMessageId: "m2", quickReply: "Kitchen" })).toBe(broken);
    expect(next(broken, { type: "RETRY" })).toMatchObject({ problem: null, pending: { clientMessageId: "m1" } });
  });

  test("a superseded message comes back as text and is not lost", () => {
    const chat = after(WAITING, { type: "TYPE", text: "and squeaks" }, failed("superseded")) as Chat;
    expect(chat).toMatchObject({ pending: null, draft: "The tap drips\nand squeaks" });
    const messages = [said("tenant", "It leaks"), said("assistant", "", QUESTION)];
    expect(next(chat, { type: "RELOADED", status: "open", messages })).toMatchObject({ step: "chat", problem: null, messages });
  });

  test("a reload that ends with a draft or an emergency goes where that answer leads", () => {
    const chat = next(WAITING, failed("superseded"));
    const reload = (turn: Turn) => next(chat, { type: "RELOADED", status: "open", messages: [said("assistant", "", turn)] });
    expect(reload(draft())).toMatchObject({ step: "review", note: "Is this right?" });
    expect(reload(EMERGENCY)).toMatchObject({ step: "review", safetyInstructions: ["Leave the home now."] });
  });

  test("a reload that nobody asked for changes nothing", () => {
    expect(next(WAITING, { type: "RELOADED", status: "open", messages: [] })).toBe(WAITING);
  });

  test("a quick reply leaves the unfinished text alone", () => {
    const chat = after(CHAT, { type: "TYPE", text: "half a sen" }, { type: "SEND", clientMessageId: "m", quickReply: "Kitchen" });
    expect(chat).toMatchObject({ draft: "half a sen", pending: { text: "Kitchen" } });
  });

  test("the form can replace the assistant at any time, with every word written so far", () => {
    const chat = after(WAITING, ok(QUESTION), { type: "TYPE", text: "kitchen" }, { type: "SEND", clientMessageId: "m2" }, failed("fatal"));
    const form = next(next(chat, { type: "TYPE", text: "please hurry" }), { type: "USE_FORM" });
    expect(form).toMatchObject({ step: "review", report: { category: null, description: "The tap drips\nkitchen\nplease hurry" } });
  });
});

describe("photos", () => {
  test("the text of a photo is added to the draft and not sent", () => {
    const chat = after(READING_PHOTO, { type: "TYPE", text: "Look:" }, { type: "PHOTO_READ", id: "p1", stored: STORED, reading: READING });
    expect(chat).toMatchObject({ draft: "Look:\nWater under the sink.", photo: { status: "read" }, pending: null });
  });

  test("a slow answer about a replaced photo is ignored", () => {
    const second = next(READING_PHOTO, { type: "PHOTO_CHOSEN", id: "p2", file });
    expect(next(second, { type: "PHOTO_READ", id: "p1", stored: STORED, reading: READING })).toBe(second);
    expect(next(second, { type: "PHOTO_FAILED", id: "p1", message: "x" })).toBe(second);
  });

  test("a message does not wait for a photo", () => {
    expect(after(READING_PHOTO, { type: "TYPE", text: "I smell gas" }, send)).toMatchObject({
      pending: { text: "I smell gas" },
      photo: { status: "failed", message: expect.stringContaining("choose it again") },
    });
  });

  test("a danger in a photo leads to the advice and keeps the words", () => {
    const reading = { ...READING, draftText: "Dark marks.", emergency: GAS };
    expect(after(READING_PHOTO, { type: "TYPE", text: "The outlet" }, { type: "PHOTO_READ", id: "p1", stored: STORED, reading })).toMatchObject({
      step: "review",
      safetyInstructions: GAS.safetyInstructions,
      report: { description: "The outlet\nDark marks.", safety: GAS.safety },
    });
  });

  test.each([
    [true, /in words/],
    [false, /hard to read/],
  ])("a photo without a text (readable: %s) says so", (readable, message) => {
    const chat = next(READING_PHOTO, { type: "PHOTO_READ", id: "p1", stored: STORED, reading: { readable, draftText: null, emergency: null } }) as Chat;
    expect(chat.photo).toEqual({ status: "failed", message: expect.stringMatching(message) });
    expect(chat.photos).toEqual([STORED]); // the repair team can still use it
  });
});

describe("the photos of a report", () => {
  const WITH_PHOTO = next(READING_PHOTO, { type: "PHOTO_READ", id: "p1", stored: STORED, reading: READING });

  test("stay through the review and back", () => {
    const review = after(WITH_PHOTO, send, ok(draft()));
    expect(review).toMatchObject({ step: "review", photos: [STORED] });
    expect(next(review, { type: "BACK" })).toMatchObject({ step: "chat", photos: [STORED] });
    expect(next(WITH_PHOTO, { type: "USE_FORM" })).toMatchObject({ photos: [STORED] });
    const urgent = { type: "PHOTO_READ" as const, id: "p1", stored: STORED, reading: { ...READING, emergency: GAS } };
    expect(next(READING_PHOTO, urgent)).toMatchObject({ step: "review", photos: [STORED] });
  });

  test("a photo that could not be read is kept, one that was not sent is not", () => {
    const lost = { type: "PHOTO_FAILED" as const, id: "p1", message: "x" };
    expect(next(READING_PHOTO, { ...lost, stored: STORED })).toMatchObject({ photos: [STORED] });
    expect(next(READING_PHOTO, lost)).toMatchObject({ photos: [], photo: { status: "failed" } });
  });

  test("removing one makes it another report", () => {
    const broken = { ...next(SENDING, { type: "REPORT_FAILED", message: "down" }), photos: [STORED] } as Review;
    expect(next(broken, { type: "REMOVE_PHOTO", id: "s1" })).toMatchObject({ photos: [], submit: null });
    const sending = { ...SENDING, photos: [STORED] };
    expect(next(sending, { type: "REMOVE_PHOTO", id: "s1" })).toBe(sending);
  });
});

describe("the report", () => {
  test("needs a trade, a text and an answer about similar tickets", () => {
    expect(canSubmit(REVIEW)).toBe(true);
    expect(canSubmit({ ...REVIEW, report: { ...REPORT, category: null } })).toBe(false);
    expect(canSubmit({ ...REVIEW, report: { ...REPORT, description: "  " } })).toBe(false);
    expect(canSubmit(CHOICE)).toBe(false);
    expect(canSubmit(next(CHOICE, { type: "CHOOSE", sameAs: "none" }) as Review)).toBe(true);
    const resolved = { ...OPEN, status: "resolved" as const };
    const turn = { ...draft(), relatedTicket: resolved } as Turn;
    expect(canSubmit(next(WAITING, ok(turn)) as Review)).toBe(true); // a closed ticket cannot be joined
  });

  test("the same report keeps its id after a failure, a changed one gets a new id", () => {
    const again: ReportEvent = { type: "SUBMIT", clientRequestId: "r2" };
    const broken = next(SENDING, { type: "REPORT_FAILED", message: "down" });
    expect(next(broken, again)).toMatchObject({ submit: { clientRequestId: "r1", sending: true } });
    expect(after(broken, { type: "EDIT", change: { description: "Worse" } }, again)).toMatchObject({ submit: { clientRequestId: "r2" } });
  });

  test("nothing changes while the report is on its way", () => {
    for (const event of [{ type: "EDIT", change: { room: null } }, { type: "CHOOSE", sameAs: "none" }, { type: "BACK" }] as const) {
      expect(next(SENDING, event)).toBe(SENDING);
    }
  });

  test("another trade forgets the tickets of the old one", () => {
    const chosen = next(CHOICE, { type: "CHOOSE", sameAs: "t1" });
    expect(next(chosen, { type: "EDIT", change: { category: "electrical" } })).toMatchObject({ candidates: [], sameAs: null });
    expect(next(chosen, { type: "EDIT", change: { room: null } })).toMatchObject({ candidates: [OPEN], sameAs: "t1" });
  });

  test("a ticket that was just closed is no longer a choice", () => {
    const sending = after(CHOICE, { type: "CHOOSE", sameAs: "t1" }, { type: "SUBMIT", clientRequestId: "r1" });
    expect(next(sending, { type: "REPORT_FAILED", message: "closed", ticketClosed: true })).toMatchObject({
      candidates: [], sameAs: null, submit: null,
    });
  });

  test("an emergency cannot go back to the chat", () => {
    expect(next(URGENT, { type: "BACK" })).toBe(URGENT);
    expect(next(REVIEW, { type: "BACK" })).toMatchObject({ step: "chat", messages: REVIEW.messages });
  });
});
