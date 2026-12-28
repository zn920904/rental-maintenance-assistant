import type { User } from "@/auth/identity";

type Reports = { reports: { userId: string | null }[] };

// The ticket as this user may read it. A roommate or an earlier tenant may have written the other
// reports, so a tenant reads only their own words. Nobody needs the ids of other people.
export function ticketFor<T extends Reports>(user: User, ticket: T) {
  const own = (report: Reports["reports"][number]) => report.userId === user.id;
  const readable = user.role === "manager" ? ticket.reports : ticket.reports.filter(own);
  return { ...ticket, reports: readable.map((report) => ({ ...report, userId: undefined, mine: own(report) })) };
}
