// Run with: pnpm -s dev:sign-in ada (the server must be running)
// Signs in as an invented person, through the same steps as a browser, and prints the session
// cookie for curl. It works only with the identity provider for development.
import { DEV_USERS } from "@/dev-idp/users";

const APP = process.env.APP_URL || "http://localhost:3001";
const sub = process.argv[2] ?? "";
const realm = (["tenants", "staff"] as const).find((r) => DEV_USERS[r].some((user) => user.sub === sub));

const jar = new Map<string, string>();
async function request(url: string, body?: URLSearchParams) {
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  const res = await fetch(url, { method: body ? "POST" : "GET", body, headers: { cookie }, redirect: "manual" });
  for (const line of res.headers.getSetCookie()) {
    const [, name, value] = line.match(/^([^=]+)=([^;]*)/) ?? [];
    if (name) jar.set(name, value);
  }
  return res;
}
const goal = (res: Response) => new URL(res.headers.get("location") ?? "", APP);

async function main() {
  if (!realm) throw new Error(`choose one of: ${Object.values(DEV_USERS).flat().map((user) => user.sub).join(", ")}`);
  const { csrfToken } = (await (await request(`${APP}/api/auth/csrf`)).json()) as { csrfToken: string };
  const start = await request(`${APP}/api/auth/signin/${realm}`, new URLSearchParams({ csrfToken, callbackUrl: APP }));
  const { origin, pathname, searchParams } = goal(start);
  const chosen = await request(origin + pathname, new URLSearchParams([...searchParams, ["sub", sub]]));
  await request(goal(chosen).href);
  const session = [...jar].find(([name]) => name.endsWith("session-token"));
  if (!session) throw new Error("the sign-in did not work; look at the log of the server");
  console.log(session.join("="));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
