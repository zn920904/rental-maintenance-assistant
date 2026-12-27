import { useEffect, useEffectEvent } from "react";

// Runs once per job. When the state moves on, the request stops and its answer is dropped.
export function useJob<Event>(
  job: string | null,
  dispatch: (event: Event) => void,
  run: (signal: AbortSignal) => Promise<Event | null>,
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
