"use client";

import { useEffect, useRef, type Dispatch } from "react";
import { ProblemText } from "@/browser/problem-text";
import { formatTime, isPast } from "@/domain/format-time";
import { ROOMS } from "@/domain/rooms";
import { CATEGORIES, TRIGGERS, type Category, type Trigger } from "@/domain/types";
import { VisitPicker } from "@/visit/visit-picker";
import type { Message, Reported } from "./api";
import { allAnswered, canSubmit, type Attached, type Chat, type ReportEvent, type ReportState, type Review } from "./machine";
import { useReport } from "./use-report";

const QUESTIONS: Record<Trigger, string> = {
  gas_smell: "Do you smell gas, or is a carbon monoxide alarm sounding?",
  fire_or_electrical: "Do you see fire, smoke or sparks, or smell burning?",
  flooding: "Is water flooding the home?",
  no_heat: "Is the heating not working at all?",
  door_not_locking: "Is there an entry door that does not lock?",
};

const TRADES: Record<Category, string> = {
  gas: "Gas",
  plumbing: "Water, taps, toilet, drains",
  heating: "Heating, cooling",
  lock: "Doors, windows, locks",
  electrical: "Electricity, lights, outlets",
  appliance: "Kitchen or laundry appliance",
  other: "Something else",
};

const roomName = (room: string) => room.charAt(0).toUpperCase() + room.slice(1).replace("_", " ");

type Home = { name: string; unit: string; timeZone: string };
type Send = { dispatch: Dispatch<ReportEvent> };

export function ReportPage({ unitId, home }: { unitId: string; home: Home }) {
  const [state, dispatch] = useReport(unitId);
  const main = useRef<HTMLElement>(null);

  // The button that was pressed is gone after each step, so the focus moves to what comes next.
  const moment = focusMoment(state);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.querySelector<HTMLElement>("[data-focus]")?.focus();
  }, [moment]);

  return (
    <main ref={main}>
      <header>
        <h1>Report a problem</h1>
        <p>
          {home.name}, unit {home.unit}
        </p>
      </header>
      <p className="notice">In danger? Leave the home and call 911 first.</p>
      <p role="status" className="status">
        {statusOf(state)}
      </p>
      {(state.step === "safety" || state.step === "starting") && <Safety state={state} dispatch={dispatch} />}
      {state.step === "chat" && <Conversation state={state} dispatch={dispatch} />}
      {state.step === "review" && <Form state={state} dispatch={dispatch} timeZone={home.timeZone} />}
      {state.step === "done" && <Done result={state.result} dispatch={dispatch} timeZone={home.timeZone} />}
    </main>
  );
}

function focusMoment(state: ReportState) {
  if (state.step === "chat") return `chat ${state.pending ? "waiting" : "ready"} ${state.problem?.kind} ${state.photo.status}`;
  if (state.step === "review") return `review ${state.candidates.length} ${state.problem !== null}`;
  return state.step === "safety" ? `safety ${state.problem !== null}` : state.step;
}

// One place that is always on the page. A new element is often not read out by a screen reader.
function statusOf(state: ReportState) {
  if (state.step === "starting") return "Starting…";
  if (state.step === "chat" && state.pending && !state.problem) return "The assistant is thinking…";
  if (state.step === "chat" && state.photo.status === "reading") return "Adding your photo…";
  if (state.step === "chat" && state.photo.status === "read") return "Your photo was added, and its text is in the message. Please check it before you send it.";
  if (state.step === "review" && state.submit?.sending) return "Sending your report…";
  return "";
}

function Safety({ state, dispatch }: { state: Extract<ReportState, { step: "safety" | "starting" }> } & Send) {
  const starting = state.step === "starting";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        dispatch({ type: "START" });
      }}
    >
      <h2>First, is anybody in danger?</h2>
      {TRIGGERS.map((trigger) => (
        <fieldset key={trigger} disabled={starting}>
          <legend>{QUESTIONS[trigger]}</legend>
          {[true, false].map((value) => (
            <label key={String(value)}>
              <input
                type="radio"
                name={trigger}
                checked={state.answers[trigger] === value}
                onChange={() => dispatch({ type: "ANSWER", trigger, value })}
              />
              {value ? "Yes" : "No"}
            </label>
          ))}
        </fieldset>
      ))}
      {!starting && state.problem && <p role="alert"><ProblemText message={state.problem} /></p>}
      <button type="submit" className="primary" data-focus disabled={starting || !allAnswered(state.answers)}>
        {!starting && state.problem ? "Try again" : "Continue"}
      </button>
    </form>
  );
}

function Conversation({ state, dispatch }: { state: Chat } & Send) {
  const { messages, pending, problem, photo, draft } = state;
  const idle = !pending && !problem;
  const last = messages.at(-1);
  const replies = idle && last?.turn?.kind === "question" ? last.turn.quickReplies : [];
  const send = (quickReply?: string) => dispatch({ type: "SEND", clientMessageId: crypto.randomUUID(), quickReply });
  return (
    <>
      <h2>What is the problem?</h2>
      <div role="log" className="log">
        {messages.map((message) => (
          <p key={message.id} className={message.role}>
            {textOf(message)}
          </p>
        ))}
        {pending && <p className="tenant">{pending.text}</p>}
      </div>
      {/* Outside the log, because a screen reader would read out every new word. */}
      {pending?.preview && <p className="assistant">{pending.preview}</p>}
      {replies.length > 0 && (
        <div className="replies">
          {replies.map((reply) => (
            <button key={reply} type="button" onClick={() => send(reply)}>
              {reply}
            </button>
          ))}
        </div>
      )}
      {problem && (
        <div role="alert">
          <p><ProblemText message={problem.message} /></p>
          {problem.kind === "retryable" && (
            <button type="button" data-focus onClick={() => dispatch({ type: "RETRY" })}>
              Try again
            </button>
          )}
          {problem.kind === "fatal" && (
            <button type="button" data-focus onClick={() => dispatch({ type: "RESET" })}>
              Start again
            </button>
          )}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label htmlFor="message">Describe the problem in your own words</label>
        <textarea
          id="message"
          rows={4}
          maxLength={10_000}
          value={draft}
          data-focus={idle ? true : undefined}
          onChange={(e) => dispatch({ type: "TYPE", text: e.target.value })}
        />
        <label htmlFor="photo">Add a photo of the damage, a label or a display</label>
        <input
          id="photo"
          type="file"
          // Without HEIC in this list, an iPhone converts its photos to JPEG.
          accept="image/jpeg,image/png,image/webp"
          disabled={!idle}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) dispatch({ type: "PHOTO_CHOSEN", id: crypto.randomUUID(), file });
            e.target.value = ""; // the same file can be chosen again
          }}
        />
        {photo.status === "failed" && <p role="alert">{photo.message}</p>}
        <Photos photos={state.photos} dispatch={dispatch} />
        <button type="submit" className="primary" disabled={!idle || !draft.trim()}>
          Send
        </button>
      </form>
      <button type="button" className="quiet" onClick={() => dispatch({ type: "USE_FORM" })}>
        Fill in the form instead
      </button>
    </>
  );
}

function textOf({ text, turn }: Message) {
  if (turn?.kind === "question" || turn?.kind === "draft") return turn.message;
  return text || "Please fill in the form.";
}

function Form({ state, dispatch, timeZone }: { state: Review; timeZone: string } & Send) {
  const { report, candidates, sameAs, safetyInstructions, note, problem, submit } = state;
  const emergency = safetyInstructions.length > 0;
  const sending = submit?.sending ?? false;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        dispatch({ type: "SUBMIT", clientRequestId: crypto.randomUUID() });
      }}
    >
      {emergency && <SafetyAdvice instructions={safetyInstructions} />}
      <h2 tabIndex={-1} data-focus={!emergency && !problem ? true : undefined}>
        {emergency ? "When you are safe, send the report" : "Check your report"}
      </h2>
      {note && <p>{note}</p>}
      <fieldset disabled={sending} className="plain">
        <label htmlFor="category">What is it about?</label>
        <select
          id="category"
          required
          value={report.category ?? ""}
          onChange={(e) => dispatch({ type: "EDIT", change: { category: CATEGORIES.find((c) => c === e.target.value) ?? null } })}
        >
          <option value="">Please choose</option>
          {CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {TRADES[category]}
            </option>
          ))}
        </select>
        <label htmlFor="room">Where is it?</label>
        <select
          id="room"
          value={report.room ?? ""}
          onChange={(e) => dispatch({ type: "EDIT", change: { room: ROOMS.find((r) => r === e.target.value) ?? null } })}
        >
          <option value="">Not sure</option>
          {ROOMS.map((room) => (
            <option key={room} value={room}>
              {roomName(room)}
            </option>
          ))}
        </select>
        <label htmlFor="description">What happened?</label>
        <textarea
          id="description"
          rows={5}
          required
          maxLength={10_000}
          value={report.description}
          onChange={(e) => dispatch({ type: "EDIT", change: { description: e.target.value } })}
        />
        <Photos photos={state.photos} dispatch={dispatch} />
      </fieldset>
      {candidates.length > 0 && (
        <fieldset disabled={sending}>
          <legend>A similar problem is already reported. Is it the same one?</legend>
          {candidates.map(({ id, openedAt }) => (
            <label key={id}>
              <input type="radio" name="sameAs" checked={sameAs === id} onChange={() => dispatch({ type: "CHOOSE", sameAs: id })} />
              Yes, the one from {formatDate(openedAt, timeZone)}
            </label>
          ))}
          <label>
            <input type="radio" name="sameAs" checked={sameAs === "none"} onChange={() => dispatch({ type: "CHOOSE", sameAs: "none" })} />
            No, this is a different problem
          </label>
        </fieldset>
      )}
      {problem && <p role="alert"><ProblemText message={problem} /></p>}
      <button type="submit" className="primary" data-focus={problem ? true : undefined} disabled={!canSubmit(state)}>
        {emergency ? "Send emergency report" : "Send report"}
      </button>
      {!emergency && (
        <button type="button" className="quiet" disabled={sending} onClick={() => dispatch({ type: "BACK" })}>
          Tell the assistant more
        </button>
      )}
      {emergency && (
        <button type="button" className="quiet" disabled={sending} onClick={() => dispatch({ type: "RESET" })}>
          This was a mistake, start again
        </button>
      )}
    </form>
  );
}

// The tenant decides what the repair team sees.
const Photos = ({ photos, dispatch }: { photos: Attached[] } & Send) =>
  photos.length > 0 && (
    <ul aria-label="Photos for the repair team" className="photos">
      {photos.map(({ id, name }) => (
        <li key={id}>
          {name}
          <button type="button" aria-label={`Remove ${name}`} onClick={() => dispatch({ type: "REMOVE_PHOTO", id })}>
            Remove
          </button>
        </li>
      ))}
    </ul>
  );

const SafetyAdvice = ({ instructions }: { instructions: string[] }) => (
  <section role="alert" className="emergency" tabIndex={-1} data-focus>
    <h2>This is an emergency</h2>
    {instructions.map((instruction) => (
      <p key={instruction}>{instruction}</p>
    ))}
  </section>
);

function Done({ result, dispatch, timeZone }: { result: Reported; timeZone: string } & Send) {
  const { ticket, safetyInstructions } = result;
  const due = (kind: "respond" | "complete") => ticket.deadlines.find((d) => d.kind === kind)?.dueAt;
  const respond = due("respond");
  const complete = due("complete");
  return (
    <>
      {safetyInstructions.length > 0 && <SafetyAdvice instructions={safetyInstructions} />}
      <h2 tabIndex={-1} data-focus={safetyInstructions.length === 0 ? true : undefined}>
        Your report was sent
      </h2>
      <dl>
        <dt>Ticket</dt>
        <dd>{ticket.id.slice(0, 8)}</dd>
        {respond && (
          <>
            <dt>You hear from us by</dt>
            <Due at={respond} timeZone={timeZone} />
          </>
        )}
        {complete && (
          <>
            <dt>Repair due by</dt>
            <Due at={complete} timeZone={timeZone} />
          </>
        )}
      </dl>
      {/* The report was added to an older ticket, and the time runs from the first one. */}
      {[respond, complete].some((at) => at && isPast(at)) && (
        <p>This problem was reported before, and we are late. If nobody has contacted you, please call the property office.</p>
      )}
      {/* An emergency does not wait for a time that suits. */}
      {ticket.severity !== "emergency" && <VisitPicker ticketId={ticket.id} timeZone={timeZone} />}
      <p>
        <a href={`/tickets/${ticket.id}`}>See this repair, and who can read the conversation</a>
      </p>
      <button type="button" onClick={() => dispatch({ type: "RESET" })}>
        Report another problem
      </button>
    </>
  );
}

const Due = ({ at, timeZone }: { at: string; timeZone: string }) => (
  <dd>
    {formatTime(at, timeZone)}
    {isPast(at) && <strong className="overdue"> · overdue</strong>}
  </dd>
);

// In the time zone of the home, not of the phone.
const formatDate = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone }).format(new Date(iso));
