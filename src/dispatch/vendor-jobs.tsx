import { answerAction } from "@/app/offers/actions";
import type { User } from "@/auth/identity";
import { Refresh } from "@/browser/refresh";
import { jobsFor, offersFor } from "@/db/dispatches";
import { formatTime } from "@/domain/format-time";

// What a company can take now, and what it has taken
export async function VendorJobs({ user, answered }: { user: User; answered?: string | string[] }) {
  const [offers, jobs] = [await offersFor(user), await jobsFor(user)];
  return (
    <>
      {answered === "ended" && <p role="alert">That offer has ended. Somebody else may have the job now.</p>}
      <h2>New jobs</h2>
      {offers.length === 0 && <p>There are none at the moment. This page looks again by itself.</p>}
      {offers.map(({ id, category, severity, property, summary, expiresAt, timeZone }) => (
        <section key={id} aria-label={`${category} at ${property}`}>
          <h3>
            {category}, {severity} · {property}
          </h3>
          {summary && <p>{summary.summary}</p>}
          <p>Please answer by {formatTime(expiresAt, timeZone)}. You see the unit after you accept.</p>
          <form action={answerAction}>
            <input type="hidden" name="offerId" value={id} />
            <button type="submit" name="answer" value="accept" className="primary">
              Accept
            </button>
            <button type="submit" name="answer" value="decline">
              Decline
            </button>
          </form>
        </section>
      ))}
      <h2>Your jobs</h2>
      {jobs.length === 0 && <p>There are none.</p>}
      <ul>
        {jobs.map(({ id, category, severity, property, unit, summary }) => (
          <li key={id}>
            {category}, {severity} · {property}, unit {unit}
            {summary && <> · {summary.headline}</>}
          </li>
        ))}
      </ul>
      <Refresh seconds={10} />
    </>
  );
}
