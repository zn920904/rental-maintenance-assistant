// Run with: pnpm -s portal:link ada [unit id] (the server must be running)
// Plays the server of the resident portal, which has signed its user in already, and prints the
// link that it would open.
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd(), true);

const APP = process.env.APP_URL || "http://localhost:3001";
const SECRET = process.env.PORTAL_SECRET || "for-development-only-portal-secret";

async function main() {
  const [subject, unitId] = process.argv.slice(2);
  if (!subject) throw new Error("say for whom, for example: pnpm -s portal:link ada");
  const name = `${subject.charAt(0).toUpperCase()}${subject.slice(1)} Example`;
  const res = await fetch(`${APP}/api/handoff`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`portal:${SECRET}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ subject, name, unitId }),
  });
  const body = (await res.json()) as { url?: string; title?: string; detail?: string };
  if (!body.url) throw new Error(`${res.status} ${body.title}: ${body.detail ?? ""}`);
  console.log(body.url);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
