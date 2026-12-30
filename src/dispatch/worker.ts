import "server-only";
import { writeBrief } from "@/ai/brief";
import type { AiCallError, AiFailureReason } from "@/ai/errors";
import { getChatModel } from "@/ai/model";
import { env } from "@/config/env";
import { briefStore } from "@/db/briefs";
import { claimDispatch, expireOffer, giveUp, offerToNext, retryLater, saveSummary, type Claim } from "@/db/dispatches";
import { getHome } from "@/db/homes";
import { getTicket } from "@/db/tickets";
import { MAX_ATTEMPTS, retryDelayMs, summaryAttempts } from "@/domain/dispatch";
import { describeForLog } from "@/http/handler";

// Only what another try can change. Missing credit or a wrong key stay as they are.
const WORTH_A_RETRY: readonly AiFailureReason[] = ["throttled", "timeout", "upstream_error", "invalid_output"];

// The model may use all of its time. The rest is for the database.
const leaseMs = () => env().AI_TIMEOUT_MS + 20_000;

const STEPS = { summarize, offer: offerToNext, wait: expireOffer };

// Takes one step of one run. False: there was nothing to do.
export async function workOnce(ticketId?: string) {
  const claim = await claimDispatch(leaseMs(), ticketId);
  if (!claim) return false;
  // Somebody took the last try and never came back.
  if (claim.attempts > MAX_ATTEMPTS) {
    console.error(`[${claim.id}] dispatch gave up: the worker stopped during ${claim.step}`);
    await giveUp(claim, "the worker stopped");
    return true;
  }
  try {
    await STEPS[claim.step](claim);
  } catch (err) {
    const failure = describeForLog(err);
    console.error(`[${claim.id}] dispatch failed at ${claim.step}, try ${claim.attempts}:`, failure);
    if (claim.attempts >= MAX_ATTEMPTS) await giveUp(claim, failure.name);
    else await retryLater(claim, retryDelayMs(claim.attempts), failure.name);
  }
  return true;
}

// Companies read a short text instead of all reports. Without it they get the job all the same.
async function summarize(claim: Claim) {
  const ticket = await getTicket(claim.ticketId);
  const { timeZone } = await getHome(ticket.unitId);
  let failure: AiCallError | undefined;
  const { brief } = await writeBrief(
    { ...ticket, timeZone },
    "vendor",
    getChatModel,
    briefStore,
    (err) => {
      failure = err;
      console.warn(`[${claim.id}] dispatch without a summary, try ${claim.attempts}:`, err.toLog());
    },
    (findings) => console.warn(`[${claim.id}] guard: ${findings.join(", ")}`),
  );
  if (failure && WORTH_A_RETRY.includes(failure.reason) && claim.attempts < summaryAttempts(ticket.severity)) {
    return retryLater(claim, retryDelayMs(claim.attempts), failure.reason);
  }
  await saveSummary(claim, brief, failure?.reason);
}

const IDLE_MS = 1_000;
const TROUBLE_MS = 5_000;

// Works until it is told to stop, and finishes the step it has begun. Nothing that goes wrong ends it.
export async function runWorker(signal: AbortSignal, work: () => Promise<boolean> = workOnce, pause = { idle: IDLE_MS, trouble: TROUBLE_MS }) {
  while (!signal.aborted) {
    let wait = pause.idle;
    try {
      if (await work()) continue;
    } catch (err) {
      // For example no database. The lease ends, and somebody takes the step again.
      console.error("worker:", describeForLog(err));
      wait = pause.trouble;
    }
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, wait);
      signal.addEventListener("abort", done);
    });
  }
}
