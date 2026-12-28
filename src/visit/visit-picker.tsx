import { useEffect, useRef, type Dispatch } from "react";
import { ProblemText } from "@/browser/problem-text";
import { canHold, type VisitEvent, type VisitState } from "./machine";
import { clock, phoneTime, visitTime, zoneName } from "./time";
import { useVisit } from "./use-visit";

type Send = { dispatch: Dispatch<VisitEvent> };
type In<Step extends VisitState["step"]> = { state: Extract<VisitState, { step: Step }> };

// Lets the tenant choose when the repair team comes. The report is stored already.
export function VisitPicker({ ticketId, timeZone }: { ticketId: string; timeZone: string }) {
  const [state, dispatch] = useVisit(ticketId);
  const section = useRef<HTMLElement>(null);

  // The first time, the focus stays on "Your report was sent".
  const acted = useRef(false);
  useEffect(() => {
    if (acted.current) section.current?.querySelector<HTMLElement>("[data-visit-focus]")?.focus();
  }, [state.step]);
  const act = (event: VisitEvent) => {
    acted.current = true;
    dispatch(event);
  };

  return (
    <section ref={section} aria-label="Visit" className="visit">
      <h2 tabIndex={-1} data-visit-focus={state.step === "review" ? undefined : true}>
        {state.step === "booked" ? "Your visit is booked" : "When can we come?"}
      </h2>
      <p role="status" className="status">
        {statusOf(state)}
      </p>
      {state.step === "choosing" && <Choose state={state} dispatch={act} timeZone={timeZone} />}
      {state.step === "review" && <Confirm state={state} dispatch={act} timeZone={timeZone} />}
      {state.step === "booked" && (
        <>
          <Time window={state.visit} timeZone={timeZone} />
          <p>
            <a href={`/api/tickets/${ticketId}/visit/calendar`}>Add to my calendar</a>
          </p>
        </>
      )}
      {state.step === "stopped" && (
        <>
          <p><ProblemText message={state.message} /></p>
          {state.canRetry && (
            <button type="button" onClick={() => act({ type: "RETRY" })}>
              Load the times again
            </button>
          )}
        </>
      )}
    </section>
  );
}

function statusOf(state: VisitState) {
  if (state.step === "loading") return "Loading the times…";
  if (state.step === "choosing" && state.holding) return "Holding this time for you…";
  if (state.step === "review" && state.confirming) return "Booking the visit…";
  return "";
}

function Choose({ state, dispatch, timeZone }: In<"choosing"> & Send & { timeZone: string }) {
  const { windows, chosen, hold, holding, notice } = state;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        dispatch({ type: "HOLD" });
      }}
    >
      {notice && <p role="alert"><ProblemText message={notice} /></p>}
      <fieldset disabled={holding} className="times">
        <legend>Times at your home ({zoneName(windows[0].startsAt, timeZone)})</legend>
        {windows.map((window) => {
          const { startsAt, free, afterDeadline } = window;
          const phone = phoneTime(window, timeZone);
          return (
            <label key={startsAt}>
              <input
                type="radio"
                name="window"
                disabled={!free}
                checked={chosen === startsAt}
                // Arrow keys change the choice, so nothing is reserved here.
                onChange={() => dispatch({ type: "CHOOSE", startsAt })}
              />
              <span>
                {visitTime(window, timeZone)}
                {phone && <small>{phone} your time</small>}
                {!free && <small>Not available</small>}
                {free && hold?.startsAt === startsAt && <small>Held for you until {clock(hold.expiresAt)}</small>}
                {free && afterDeadline && <small>After the repair due date</small>}
              </span>
            </label>
          );
        })}
      </fieldset>
      <button type="submit" className="primary" disabled={!canHold(state)}>
        Continue
      </button>
    </form>
  );
}

function Confirm({ state, dispatch, timeZone }: In<"review"> & Send & { timeZone: string }) {
  const { hold, confirming, problem } = state;
  return (
    <>
      <Time window={hold} timeZone={timeZone} />
      <p>We are holding this time for you until {clock(hold.expiresAt)}. It is not booked yet.</p>
      {problem && <p role="alert"><ProblemText message={problem} /></p>}
      <div className="replies">
        {/* Not disabled while booking, because that would lose the focus. The machine ignores a second click. */}
        <button type="button" className="primary" data-visit-focus aria-disabled={confirming} onClick={() => dispatch({ type: "CONFIRM" })}>
          {problem ? "Try again" : "Confirm visit"}
        </button>
        <button type="button" aria-disabled={confirming} onClick={() => dispatch({ type: "CHANGE_TIME" })}>
          Choose another time
        </button>
      </div>
    </>
  );
}

function Time({ window, timeZone }: { window: { startsAt: string; endsAt: string }; timeZone: string }) {
  const phone = phoneTime(window, timeZone);
  return (
    <p className="when">
      <strong>{visitTime(window, timeZone)}</strong> {zoneName(window.startsAt, timeZone)}
      {phone && <small>{phone} your time</small>}
    </p>
  );
}
