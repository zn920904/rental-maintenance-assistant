import { randomUUID } from "node:crypto";
import { dispatchAction } from "@/app/tickets/[ticketId]/actions";
import { Refresh } from "@/browser/refresh";
import type { findDispatch } from "@/db/dispatches";
import { formatTime } from "@/domain/format-time";

type Run = NonNullable<Awaited<ReturnType<typeof findDispatch>>>;
type Props = { run: Run | undefined; ticketId: string; open: boolean; manager: boolean; timeZone: string };

const WORDS: Record<string, string> = {
  started: "Search started",
  hurried: "It became an emergency, so everybody has less time to answer",
  summarized: "Summary written",
  summary_skipped: "Went on without a summary",
  retry: "Trying again",
  offered: "Asked",
  accepted: "Accepted by",
  declined: "Declined by",
  expired: "No answer in time",
  nobody: "Nobody is left to ask",
  stopped: "Search stopped",
  failed: "Search failed",
  mail_failed: "Mail could not be sent",
};

const MAILS: Record<string, string> = { offer: "to the company", no_company: "to the property office" };

// Who does the repair, or how far the search is. Tenants see the result, managers every step.
export function SearchStatus({ run, ticketId, open, manager, timeZone }: Props) {
  const going = run?.status === "working" || run?.status === "waiting";
  const canStart = manager && open && !going && run?.status !== "accepted";
  // Somebody can start a search, or another one, at any time. Only a company that has the job is final.
  const news = open && run?.status !== "accepted" && <Refresh seconds={going ? 5 : 15} />;
  if (!canStart && (!run || run.status === "stopped")) return news || null;
  return (
    <section aria-label="Repair company">
      <h2>Repair company</h2>
      {run && <p role={manager && needsHelp(run) ? "alert" : undefined}>{sentence(run, manager)}</p>}
      {canStart && (
        <form action={dispatchAction}>
          <input type="hidden" name="ticketId" value={ticketId} />
          {/* One id for this page, so a double click is one search. */}
          <input type="hidden" name="clientRequestId" value={randomUUID()} />
          <button type="submit">{run ? "Search again" : "Find a company"}</button>
        </form>
      )}
      {manager && run && (
        <details>
          <summary>What happened so far</summary>
          <ol>
            {run.history.map(({ what, detail, at }, i) => (
              <li key={i}>
                {WORDS[what] ?? what}
                {detail && `: ${MAILS[detail] ?? detail}`} <small>({formatTime(at, timeZone)})</small>
              </li>
            ))}
          </ol>
        </details>
      )}
      {news}
    </section>
  );
}

const needsHelp = (run: Run) => run.late || run.status === "nobody" || run.status === "failed";

function sentence({ status, vendor, late }: Run, manager: boolean) {
  if (status === "accepted") return `${vendor} took the job.`;
  if (status === "stopped") return "The search was stopped.";
  if (status === "nobody" || status === "failed" || late) {
    return manager
      ? "No company was found automatically. Please call one yourself."
      : "No company has taken the job yet. If it cannot wait, please call the property office.";
  }
  return "We are asking repair companies.";
}
