import type { Hold, Options, Visit, VisitWindow } from "./api";

// Choosing a time for the visit, as a state machine like the report page.
// The report is already stored, so the tenant can leave at any point.

export type VisitState =
  | { step: "loading"; notice: string | null }
  | {
      step: "choosing";
      windows: VisitWindow[];
      // What is marked on the screen. It is reserved only after "Continue".
      chosen: string | null;
      hold: Hold | null;
      holding: boolean;
      notice: string | null;
    }
  | { step: "review"; hold: Hold; confirming: boolean; problem: string | null }
  | { step: "booked"; visit: Visit }
  | { step: "stopped"; message: string; canRetry: boolean };

export type VisitEvent =
  | { type: "LOADED"; options: Options }
  | { type: "CHOOSE"; startsAt: string }
  | { type: "HOLD" }
  | { type: "HELD"; hold: Hold }
  | { type: "TAKEN" }
  | { type: "CHANGE_TIME" }
  | { type: "CONFIRM" }
  | { type: "BOOKED"; visit: Visit }
  // Nothing was decided. The same request can be sent again.
  | { type: "FAILED"; message: string }
  // What the page shows is out of date, so it is loaded again.
  | { type: "OUTDATED"; notice: string | null }
  // Sending again cannot help.
  | { type: "STOPPED"; message: string }
  | { type: "RETRY" };

export const LOADING: VisitState = { step: "loading", notice: null };
const NO_TIMES = "There are no times to choose from here. Your report is safe, and we will arrange the visit with you.";

export const canHold = (state: VisitState) => state.step === "choosing" && state.chosen !== null && !state.holding;

export function next(state: VisitState, event: VisitEvent): VisitState {
  switch (state.step) {
    case "loading":
      if (event.type === "LOADED") return loaded(event.options, state.notice);
      if (event.type === "FAILED") return { step: "stopped", message: event.message, canRetry: true };
      return event.type === "STOPPED" ? stopped(event.message) : state;
    case "choosing":
      if (!state.holding) {
        if (event.type === "CHOOSE") {
          const free = state.windows.some((w) => w.startsAt === event.startsAt && w.free);
          return free ? { ...state, chosen: event.startsAt, notice: null } : state;
        }
        return event.type === "HOLD" && canHold(state) ? { ...state, holding: true, notice: null } : state;
      }
      switch (event.type) {
        case "HELD":
          return { step: "review", hold: event.hold, confirming: false, problem: null };
        case "TAKEN": {
          const windows = state.windows.map((w) => (w.startsAt === state.chosen ? { ...w, free: false } : w));
          if (!windows.some((w) => w.free)) return stopped(NO_TIMES);
          const notice = "Somebody else just took that time. Please choose another one.";
          return { ...state, windows, chosen: null, holding: false, notice };
        }
        case "FAILED":
          return { ...state, holding: false, notice: event.message };
        case "OUTDATED":
          return { step: "loading", notice: event.notice };
        case "STOPPED":
          return stopped(event.message);
        default:
          return state;
      }
    case "review":
      if (!state.confirming) {
        if (event.type === "CONFIRM") return { ...state, confirming: true, problem: null };
        return event.type === "CHANGE_TIME" ? LOADING : state;
      }
      switch (event.type) {
        case "BOOKED":
          return { step: "booked", visit: event.visit };
        case "FAILED":
          return { ...state, confirming: false, problem: event.message };
        case "OUTDATED":
          return { step: "loading", notice: event.notice };
        case "STOPPED":
          return stopped(event.message);
        default:
          return state;
      }
    case "stopped":
      return event.type === "RETRY" && state.canRetry ? LOADING : state;
    case "booked":
      return state;
  }
}

function loaded({ visit, hold, windows }: Options, notice: string | null): VisitState {
  if (visit) return { step: "booked", visit };
  if (!windows.some((w) => w.free)) return { step: "stopped", message: NO_TIMES, canRetry: false };
  const chosen = windows.find((w) => w.free && w.startsAt === hold?.startsAt)?.startsAt ?? null;
  return { step: "choosing", windows, hold, chosen, holding: false, notice };
}

const stopped = (message: string): VisitState => ({ step: "stopped", message, canRetry: false });
