import { loadEnvConfig } from "@next/env";

// Load the .env files before any module reads process.env.
loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");

// Looks for companies for open tickets. Any number of these can run at the same time.
async function main() {
  const { env } = await import("@/config/env");
  const { db } = await import("@/db/client");
  const { runWorker } = await import("@/dispatch/worker");
  const { AI_PROVIDER, DISPATCH_TIME_SCALE } = env();
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"] as const) {
    process.once(name, () => {
      console.log("worker: finishing the current step");
      stop.abort();
    });
  }
  console.log(`worker: started, model ${AI_PROVIDER}, time scale ${DISPATCH_TIME_SCALE}`);
  await runWorker(stop.signal);
  await db().$client.end();
  console.log("worker: stopped");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
