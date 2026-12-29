import { loadEnvConfig } from "@next/env";

// Load the .env files before any module reads process.env.
loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");

const MINUTE = 60_000;

// Looks for companies for open tickets and sends the mail. Any number of these can run at the same time.
async function main() {
  const { env } = await import("@/config/env");
  const { db } = await import("@/db/client");
  const { startMissing } = await import("@/db/dispatches");
  const { runWorker, workOnce } = await import("@/dispatch/worker");
  const { mailOnce } = await import("@/mail/worker");
  const { AI_PROVIDER, DISPATCH_TIME_SCALE } = env();
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const) {
    process.once(name, () => {
      console.log("worker: finishing the current step");
      stop.abort();
    });
  }
  console.log(`worker: started, model ${AI_PROVIDER}, time scale ${DISPATCH_TIME_SCALE}`);
  // Side by side, so a mail server that does not answer holds up no search.
  await Promise.all([
    runWorker(stop.signal, () => workOnce()),
    runWorker(stop.signal, () => mailOnce()),
    runWorker(stop.signal, () => startMissing(), { idle: MINUTE, trouble: MINUTE }),
  ]);
  await db().$client.end();
  console.log("worker: stopped");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
