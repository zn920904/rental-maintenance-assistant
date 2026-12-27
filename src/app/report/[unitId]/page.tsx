import { notFound } from "next/navigation";
import { getHome } from "@/db/homes";
import { NotFoundError } from "@/domain/errors";
import { idFrom } from "@/http/input";
import { ReportPage } from "@/report/report-page";

// The page of one home. The link is all that is needed until there is a sign-in.
export default async function Page({ params }: PageProps<"/report/[unitId]">) {
  const { unitId, home } = await load((await params).unitId);
  return <ReportPage unitId={unitId} home={home} />;
}

async function load(value: string) {
  try {
    const unitId = idFrom(value, "unit");
    const { name, unit, timeZone } = await getHome(unitId);
    return { unitId, home: { name, unit, timeZone } };
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
}
