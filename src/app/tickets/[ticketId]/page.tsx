import { orNotFound, userOf } from "@/app/load";
import { Account } from "@/auth/account";
import { requireTicket } from "@/db/access";
import { findDispatch } from "@/db/dispatches";
import { getHome } from "@/db/homes";
import { conversationsOf, readsOf, SHARE_DAYS } from "@/db/shares";
import { getTicket } from "@/db/tickets";
import { SearchStatus } from "@/dispatch/search-status";
import { formatTime, isPast } from "@/domain/format-time";
import { ticketFor } from "@/domain/ticket-view";
import { idFrom } from "@/http/input";
import { shareAction, stopSharingAction } from "./actions";

// One repair, for the people of the home and the managers of the property
export default async function TicketPage({ params }: PageProps<"/tickets/[ticketId]">) {
  const given = (await params).ticketId;
  const user = await userOf(`/tickets/${given}`);
  const ticketId = await orNotFound(async () => {
    const id = idFrom(given, "ticket");
    await requireTicket(user, id, "ticket:read");
    return id;
  });
  const ticket = ticketFor(user, await getTicket(ticketId));
  const { name, unit, timeZone } = await getHome(ticket.unitId);
  const conversations = await conversationsOf(user, ticketId);
  const run = await findDispatch(ticketId);
  const due = ticket.deadlines.find((d) => d.kind === "complete")?.dueAt;
  const open = ticket.status === "open";
  return (
    <>
      <Account user={user} />
      <main>
        <header>
          <h1>Repair: {ticket.category}</h1>
          <p>
            {name}, unit {unit}
          </p>
        </header>
        <dl>
          <dt>Ticket</dt>
          <dd>{ticketId.slice(0, 8)}</dd>
          <dt>Status</dt>
          <dd>
            {ticket.status}, {ticket.severity}
          </dd>
          {due && (
            <>
              <dt>Repair due by</dt>
              <dd>
                {formatTime(due, timeZone)}
                {open && isPast(due) && <strong className="overdue"> · overdue</strong>}
              </dd>
            </>
          )}
        </dl>
        <SearchStatus run={run} ticketId={ticketId} open={open} manager={user.role === "manager"} timeZone={timeZone} />
        <h2>{user.role === "manager" ? "Reports" : "What you reported"}</h2>
        {ticket.reports.length === 0 && <p>Somebody else in this home reported it.</p>}
        <ul>
          {ticket.reports.map(({ id, description, reportedAt }) => (
            <li key={id}>
              {description} <small>({formatTime(reportedAt, timeZone)})</small>
            </li>
          ))}
        </ul>
        {conversations.map(({ id, mine, sharedUntil }) =>
          mine ? (
            <Sharing key={id} conversationId={id} ticketId={ticketId} open={open} sharedUntil={sharedUntil} timeZone={timeZone} />
          ) : (
            <p key={id}>
              {/* Not a <Link>: it would load the page, and write a visit into the log, before the click. */}
              <a href={`/conversations/${id}`}>Read the conversation with the assistant</a> (the tenant allows it until{" "}
              {formatTime(sharedUntil!, timeZone)}, and sees that it was read)
            </p>
          ),
        )}
        {user.role === "manager" && conversations.length === 0 && (
          <p>No conversation is shared with you. Only the tenant can do that, on this page.</p>
        )}
      </main>
    </>
  );
}

type SharingProps = { conversationId: string; ticketId: string; open: boolean; sharedUntil: Date | null; timeZone: string };

async function Sharing({ conversationId, ticketId, open, sharedUntil, timeZone }: SharingProps) {
  const { times, last } = await readsOf(conversationId);
  const shared = open && sharedUntil;
  return (
    <section aria-label="Your conversation">
      <h2>Your conversation with the assistant</h2>
      {shared ? (
        <p>The property managers can read all of it until {formatTime(sharedUntil, timeZone)}.</p>
      ) : (
        <p>Only you can read it. The property managers see your report, but not the conversation.</p>
      )}
      {open && (
        <form action={shared ? stopSharingAction : shareAction}>
          <input type="hidden" name="conversationId" value={conversationId} />
          <input type="hidden" name="ticketId" value={ticketId} />
          <button type="submit">{shared ? "Stop sharing" : `Let the managers read it for ${SHARE_DAYS} days`}</button>
        </form>
      )}
      <p className="reads">
        {last ? `Managers opened it ${times} time${times === 1 ? "" : "s"}, last on ${formatTime(last, timeZone)}.` : "No manager has opened it."}
      </p>
    </section>
  );
}
