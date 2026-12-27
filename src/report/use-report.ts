import { useEffect, useEffectEvent, useReducer } from "react";
import { addPhoto, reload, sendMessage, sendReport, startConversation } from "./effects";
import { INITIAL, next, type ReportEvent } from "./machine";

// Connects the machine to the server. The state says what it is waiting for.
export function useReport(unitId: string) {
  const [state, dispatch] = useReducer(next, INITIAL);
  const request: typeof fetch = (...args) => fetch(...args);

  let job: string | null = null;
  if (state.step === "starting") job = "start";
  if (state.step === "chat" && state.problem?.kind === "superseded") job = "reload";
  if (state.step === "chat" && state.pending && !state.problem) job = `message:${state.pending.clientMessageId}`;
  if (state.step === "review" && state.submit?.sending) job = `report:${state.submit.clientRequestId}`;

  useJob(job, dispatch, async (signal) => {
    if (state.step === "starting") return startConversation(request, unitId, state.answers, signal);
    if (state.step === "review") return sendReport(request, unitId, state, signal);
    if (state.step !== "chat") return null;
    if (!state.pending) return reload(request, state.conversationId, signal);
    return sendMessage(request, state.conversationId, state.pending, {
      signal,
      onText: (text) => {
        if (!signal.aborted) dispatch({ type: "PREVIEW", text });
      },
    });
  });

  // A photo is sent and read beside the conversation, so typing goes on.
  const photo = state.step === "chat" && state.photo.status === "reading" ? state.photo : null;
  useJob(photo && `photo:${photo.id}`, dispatch, async (signal) => {
    if (state.step !== "chat" || !photo) return null;
    return addPhoto(request, state.conversationId, photo, signal);
  });

  return [state, dispatch] as const;
}

// Runs once per job. When the state moves on, the request stops and its answer is dropped.
function useJob(
  job: string | null,
  dispatch: (event: ReportEvent) => void,
  run: (signal: AbortSignal) => Promise<ReportEvent | null>,
) {
  const start = useEffectEvent(run);
  useEffect(() => {
    if (!job) return;
    const abandoned = new AbortController();
    void start(abandoned.signal).then((event) => {
      if (event && !abandoned.signal.aborted) dispatch(event);
    });
    return () => abandoned.abort();
  }, [job, dispatch]);
}
