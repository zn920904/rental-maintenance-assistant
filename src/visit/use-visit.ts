import { useReducer } from "react";
import { useJob } from "@/browser/use-job";
import { confirmTime, holdTime, loadTimes } from "./effects";
import { LOADING, next } from "./machine";

export function useVisit(ticketId: string) {
  const [state, dispatch] = useReducer(next, LOADING);
  const request: typeof fetch = (...args) => fetch(...args);

  let job: string | null = null;
  if (state.step === "loading") job = "load";
  if (state.step === "choosing" && state.holding) job = `hold:${state.chosen}`;
  if (state.step === "review" && state.confirming) job = `confirm:${state.hold.id}`;

  useJob(job, dispatch, async (signal) => {
    if (state.step === "loading") return loadTimes(request, ticketId, signal);
    if (state.step === "choosing" && state.chosen) return holdTime(request, ticketId, state.chosen, signal);
    if (state.step === "review") return confirmTime(request, ticketId, state.hold.id, signal);
    return null;
  });
  return [state, dispatch] as const;
}
