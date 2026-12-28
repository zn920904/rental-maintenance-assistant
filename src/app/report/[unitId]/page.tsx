import { notFound, redirect } from "next/navigation";
import { Account } from "@/auth/account";
import type { User } from "@/auth/identity";
import { currentUser } from "@/auth/session";
import { requireHome } from "@/db/access";
import { getHome } from "@/db/homes";
import { NotFoundError } from "@/domain/errors";
import { idFrom } from "@/http/input";
import { ReportPage } from "@/report/report-page";

// The page of one home, for the people who live there
export default async function Page({ params }: PageProps<"/report/[unitId]">) {
  const given = (await params).unitId;
  const user = await currentUser();
  if (!user) redirect(`/sign-in?callbackUrl=${encodeURIComponent(`/report/${given}`)}`);
  const { unitId, home } = await load(user, given);
  return (
    <>
      <Account user={user} />
      <ReportPage unitId={unitId} home={home} />
    </>
  );
}

async function load(user: User, value: string) {
  try {
    const unitId = idFrom(value, "unit");
    await requireHome(user, unitId);
    const { name, unit, timeZone } = await getHome(unitId);
    return { unitId, home: { name, unit, timeZone } };
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
}
