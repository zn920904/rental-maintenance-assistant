import type { Severity } from "./types";

// The search for a company that takes a job. It can last for hours, so no request waits for it: a worker
// takes one step at a time, and everything in between is a row in the database.

export const DISPATCH_STEPS = ["summarize", "offer", "wait"] as const;
export type DispatchStep = (typeof DISPATCH_STEPS)[number];

// accepted: a company has the job. nobody: all were asked. stopped: not needed any more.
// failed: our mistake. After "nobody" and "failed" a person has to look for a company.
export const DISPATCH_OUTCOMES = ["accepted", "nobody", "stopped", "failed"] as const;
export type DispatchOutcome = (typeof DISPATCH_OUTCOMES)[number];
export type DispatchStatus = "working" | "waiting" | DispatchOutcome;

export const OFFER_ANSWERS = ["accepted", "declined", "expired", "withdrawn"] as const;

export const statusOf = (step: DispatchStep, outcome: DispatchOutcome | null): DispatchStatus =>
  outcome ?? (step === "wait" ? "waiting" : "working");

const MINUTE = 60_000;

// How long one company may think before the next one is asked. Policy, like the deadlines.
const OFFER_MS: Record<Severity, number> = { emergency: 10 * MINUTE, urgent: 2 * 60 * MINUTE, routine: 8 * 60 * MINUTE };
export const offerMs = (severity: Severity, timeScale = 1) => OFFER_MS[severity] * timeScale;

// An emergency tries once. Nobody waits for a summary while water runs into the flat below.
export const summaryAttempts = (severity: Severity) => (severity === "emergency" ? 1 : 4);

// Counted when a step is taken, not when it fails, so a step that kills the worker ends as well.
export const MAX_ATTEMPTS = 5;

const BASE_MS = 2_000;
const CAP_MS = 60_000;

// The limit doubles, and the delay is any time below it. Runs that failed together do not come back together.
export const retryDelayMs = (attempt: number, random = Math.random, capMs = CAP_MS) =>
  Math.floor(random() * Math.min(capMs, BASE_MS * 2 ** (attempt - 1)));
