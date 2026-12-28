import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { signInAction } from "@/auth/actions";
import { safeCallback, type Realm } from "@/auth/identity";
import { providers } from "@/auth/providers";
import { currentUser } from "@/auth/session";
import { env } from "@/config/env";

const LABELS: Record<Realm, string> = { tenants: "I am a tenant", staff: "I work here" };

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const { error, callbackUrl } = await searchParams;
  const { APP_URL } = env();
  // After a failed sign-in, Auth.js keeps the page the user came from only in a cookie.
  const name = `${APP_URL.startsWith("https:") ? "__Secure-" : ""}authjs.callback-url`;
  const goal = safeCallback(callbackUrl ?? (await cookies()).get(name)?.value, APP_URL);
  if (await currentUser()) redirect(goal);
  const available = providers();
  return (
    <main>
      <header>
        <h1>Sign in</h1>
        <p>To report a problem in your home, or to work on one</p>
      </header>
      {/* Nobody should look for a password first. */}
      <p className="notice">In danger? Leave the home and call 911 first.</p>
      {error && <p role="alert">The sign-in did not work. Please try again.</p>}
      {available.length === 0 && <p role="alert">Signing in is not set up on this server.</p>}
      {available.map(({ realm }) => (
        <form key={realm} action={signInAction} className="realm">
          <input type="hidden" name="realm" value={realm} />
          <input type="hidden" name="callbackUrl" value={goal} />
          <button type="submit" className={realm === "tenants" ? "primary" : undefined}>
            {LABELS[realm]}
          </button>
        </form>
      ))}
    </main>
  );
}
