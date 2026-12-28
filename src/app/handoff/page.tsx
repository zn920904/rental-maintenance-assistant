import { currentUser } from "@/auth/session";
import { findHandoff } from "@/db/handoffs";
import { isToken, pathOf } from "@/handoff/links";
import { describeForLog } from "@/http/handler";
import { continueAction } from "./actions";

// Opening a link signs nobody in. Somebody could send a link of their own account, so the page
// says whose account it is and waits for a click. What it shows comes only from the database.
export default async function HandoffPage({ searchParams }: PageProps<"/handoff">) {
  const { t: token } = await searchParams;
  const handoff = await findHandoff(token).catch((err) => {
    console.error("hand-off lookup failed:", describeForLog(err));
    return { state: "down" as const };
  });
  if (handoff.state === "used") console.warn("a used hand-off link was opened again");
  return (
    <main>
      <h1>Rental Maintenance Assistant</h1>
      <p className="notice">In danger? Leave the home and call 911 first.</p>
      {handoff.state === "ready" && (
        <Continue token={token as string} name={handoff.user.name} other={await otherName(handoff.user.id)} />
      )}
      {handoff.state === "used" && <p>This link was already used. Please go back to the resident portal and open a new one.</p>}
      {handoff.state === "unknown" && (
        <p>This link does not work any more. Please go back to the resident portal and open a new one.</p>
      )}
      {handoff.state === "down" && (
        <p role="alert">
          The link cannot be checked right now. {isToken(token) && <a href={pathOf(token)}>Try again</a>}
        </p>
      )}
      <p>
        <a href="/sign-in">Sign in without the portal</a>
      </p>
    </main>
  );
}

const Continue = ({ token, name, other }: { token: string; name: string; other: string | null }) => (
  <form action={continueAction}>
    <h2>Continue as {name}?</h2>
    {other && <p>You are signed in as {other} now. Continuing ends that.</p>}
    <p>If this is not you, close this page.</p>
    <input type="hidden" name="token" value={token} />
    <button type="submit" className="primary">
      Continue as {name}
    </button>
  </form>
);

async function otherName(userId: string) {
  const user = await currentUser();
  return user && user.id !== userId ? user.name : null;
}
