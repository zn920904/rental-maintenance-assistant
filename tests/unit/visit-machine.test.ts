import { describe, expect, test } from "vitest";
import type { Options } from "@/visit/api";
import { confirmTime, holdTime, loadTimes } from "@/visit/effects";
import { canHold, LOADING, next, type VisitEvent, type VisitState } from "@/visit/machine";

const A = { startsAt: "2027-01-14T14:00:00Z", endsAt: "2027-01-14T18:00:00Z" };
const B = { startsAt: "2027-01-14T19:00:00Z", endsAt: "2027-01-14T23:00:00Z" };
const TAKEN = { startsAt: "2027-01-15T14:00:00Z", endsAt: "2027-01-15T18:00:00Z" };
const open = { free: true, afterDeadline: false };
const HOLD = { id: "h1", ...A, expiresAt: "2027-01-13T10:05:00Z" };
const VISIT = { id: "h1", ...A };
const OPTIONS: Options = { visit: null, hold: null, windows: [{ ...A, ...open }, { ...B, ...open }, { ...TAKEN, ...open, free: false }] };

const after = (state: VisitState, ...events: VisitEvent[]) => events.reduce(next, state);
const loaded = (change: Partial<Options> = {}): VisitEvent => ({ type: "LOADED", options: { ...OPTIONS, ...change } });
const CHOOSING = next(LOADING, loaded());
const CHOSEN = next(CHOOSING, { type: "CHOOSE", startsAt: A.startsAt });
const HOLDING = next(CHOSEN, { type: "HOLD" });
const REVIEW = next(HOLDING, { type: "HELD", hold: HOLD });
const CONFIRMING = next(REVIEW, { type: "CONFIRM" });

const STATES: Record<string, VisitState> = {
  loading: LOADING,
  choosing: CHOOSING,
  "choosing, chosen": CHOSEN,
  "choosing, holding": HOLDING,
  review: REVIEW,
  "review, confirming": CONFIRMING,
  booked: { step: "booked", visit: VISIT },
  "stopped, can retry": next(LOADING, { type: "FAILED", message: "x" }),
  stopped: next(LOADING, { type: "STOPPED", message: "x" }),
};
const EVENTS: [string, VisitEvent][] = [
  ["LOADED", loaded()],
  ["LOADED (visit)", loaded({ visit: VISIT })],
  ["LOADED (no times)", loaded({ windows: [] })],
  ["CHOOSE", { type: "CHOOSE", startsAt: B.startsAt }],
  ["CHOOSE (not free)", { type: "CHOOSE", startsAt: TAKEN.startsAt }],
  ["HOLD", { type: "HOLD" }],
  ["HELD", { type: "HELD", hold: HOLD }],
  ["TAKEN", { type: "TAKEN" }],
  ["CHANGE_TIME", { type: "CHANGE_TIME" }],
  ["CONFIRM", { type: "CONFIRM" }],
  ["BOOKED", { type: "BOOKED", visit: VISIT }],
  ["FAILED", { type: "FAILED", message: "x" }],
  ["OUTDATED", { type: "OUTDATED", notice: "x" }],
  ["STOPPED", { type: "STOPPED", message: "x" }],
  ["RETRY", { type: "RETRY" }],
];

function nameOf(state: VisitState) {
  if (state.step === "choosing") return state.holding ? "choosing, holding" : state.chosen ? "choosing, chosen" : "choosing";
  if (state.step === "review") return state.confirming ? "review, confirming" : "review";
  return state.step === "stopped" && state.canRetry ? "stopped, can retry" : state.step;
}

test("the table of all transitions", async () => {
  const rows = Object.entries(STATES).map(([name, state]) => {
    const arrows = EVENTS.filter(([, event]) => next(state, event) !== state);
    return `## ${name}\n\n${arrows.map(([label, event]) => `- ${label} -> ${nameOf(next(state, event))}\n`).join("")}`;
  });
  await expect(`# Transitions of the visit\n\n${rows.join("\n")}`).toMatchFileSnapshot("./visit-transitions.md");
});

describe("choosing", () => {
  test("a time that was taken is shown as taken, and the choice is gone", () => {
    const state = next(HOLDING, { type: "TAKEN" });
    expect(state).toMatchObject({ step: "choosing", chosen: null, holding: false, windows: [{ free: false }, { free: true }, { free: false }] });
    expect(canHold(state)).toBe(false);
    // Nothing is left after the second one.
    expect(after(state, { type: "CHOOSE", startsAt: B.startsAt }, { type: "HOLD" }, { type: "TAKEN" })).toMatchObject({ step: "stopped", canRetry: false });
  });

  test("coming back marks the time that is still held", () => {
    expect(after(REVIEW, { type: "CHANGE_TIME" }, loaded({ hold: HOLD }))).toMatchObject({ step: "choosing", chosen: A.startsAt, hold: HOLD });
    expect(next(LOADING, loaded({ hold: { ...HOLD, startsAt: "2027-01-12T14:00:00Z" } }))).toMatchObject({ chosen: null });
  });

  test("the reason for loading again stays on the screen", () => {
    expect(after(CONFIRMING, { type: "OUTDATED", notice: "not held" }, loaded())).toMatchObject({ step: "choosing", notice: "not held" });
  });

  test("a failed confirmation keeps the hold", () => {
    const failed = next(CONFIRMING, { type: "FAILED", message: "down" });
    expect(failed).toMatchObject({ step: "review", hold: HOLD, problem: "down" });
    expect(next(failed, { type: "CONFIRM" })).toMatchObject({ confirming: true, hold: HOLD, problem: null });
  });
});

describe("what an answer means", () => {
  const { signal } = new AbortController();
  const refuse = (status: number, code: string) => async () => Response.json({ type: `urn:rental-maintenance:problem:${code}` }, { status });

  test.each([
    [409, "window_taken", { type: "TAKEN" }],
    [409, "window_not_offered", { type: "OUTDATED", notice: expect.stringContaining("no longer on offer") }],
    [409, "already_booked", { type: "OUTDATED", notice: null }],
    [409, "ticket_closed", { type: "STOPPED", message: expect.stringContaining("closed") }],
    [404, "not_found", { type: "STOPPED", message: expect.stringContaining("Your report is safe") }],
    [401, "sign_in_required", { type: "FAILED", message: expect.stringContaining("signed out") }],
    [429, "", { type: "FAILED", message: expect.any(String) }],
    [500, "internal_error", { type: "FAILED", message: expect.any(String) }],
  ])("holding: %i %s", async (status, code, event) => {
    expect(await holdTime(refuse(status, code), "t1", A.startsAt, signal)).toEqual(event);
  });

  test("confirming after the hold ended, and without a connection", async () => {
    expect(await confirmTime(refuse(409, "hold_expired"), "t1", "h1", signal)).toEqual({ type: "OUTDATED", notice: expect.stringContaining("not held") });
    const offline = async () => Promise.reject(new TypeError("offline"));
    expect(await confirmTime(offline, "t1", "h1", signal)).toEqual({ type: "FAILED", message: expect.stringContaining("not confirmed") });
    expect(await loadTimes(offline, "t1", signal)).toMatchObject({ type: "FAILED" });
  });
});
