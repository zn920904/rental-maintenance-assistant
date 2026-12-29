import Link from "next/link";
import { redirect } from "next/navigation";
import { Account } from "@/auth/account";
import { currentUser } from "@/auth/session";
import { homesOf } from "@/db/access";
import { ticketsNeedingHelp } from "@/db/dispatches";
import { openTicketsFor } from "@/db/shares";
import { VendorJobs } from "@/dispatch/vendor-jobs";
import { formatTime } from "@/domain/format-time";

export default async function HomePage({ searchParams }: PageProps<"/">) {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  const homes = user.role === "tenant" ? await homesOf(user) : [];
  const repairs = await openTicketsFor(user);
  const alone = user.role === "manager" ? await ticketsNeedingHelp(repairs.map((r) => r.id)) : new Set();
  return (
    <>
      <Account user={user} />
      <main>
        <h1>Rental Maintenance Assistant</h1>
        <p className="notice">In danger? Leave the home and call 911 first.</p>
        {homes.length > 0 && (
          <ul>
            {homes.map(({ unitId, name, unit }) => (
              <li key={unitId}>
                <Link href={`/report/${unitId}`}>
                  Report a problem in {name}, unit {unit}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {user.role === "tenant" && homes.length === 0 && <p>No home is connected to your account. Please call the property office.</p>}
        {(user.role === "tenant" || user.role === "manager") && (
          <>
            <h2>Open repairs</h2>
            {repairs.length === 0 && <p>There are none.</p>}
            <ul>
              {repairs.map(({ id, category, severity, openedAt, name, unit, timeZone }) => (
                <li key={id}>
                  <Link href={`/tickets/${id}`}>
                    {category}, {severity}
                  </Link>{" "}
                  · {name}, unit {unit} · {formatTime(openedAt, timeZone)}
                  {alone.has(id) && <strong> · no company found</strong>}
                </li>
              ))}
            </ul>
          </>
        )}
        {user.role === "vendor" && <VendorJobs user={user} answered={(await searchParams).offer} />}
        {user.role === null && <p>Your account has no role here yet. Please ask your administrator.</p>}
      </main>
    </>
  );
}
