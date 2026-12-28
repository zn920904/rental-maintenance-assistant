import Link from "next/link";
import { redirect } from "next/navigation";
import { Account } from "@/auth/account";
import { currentUser } from "@/auth/session";
import { homesOf } from "@/db/access";

export default async function HomePage() {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  const homes = user.role === "tenant" ? await homesOf(user) : [];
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
        {(user.role === "manager" || user.role === "vendor") && <p>The pages for managers and vendors are not built yet. The API works.</p>}
        {user.role === null && <p>Your account has no role here yet. Please ask your administrator.</p>}
      </main>
    </>
  );
}
