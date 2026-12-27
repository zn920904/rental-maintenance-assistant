import { loadEnvConfig } from "@next/env";

// Load the .env files before any module reads process.env.
loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");

// Deletes photos that were uploaded more than a day ago and never sent with a report. Run it daily.
const ONE_DAY = 24 * 60 * 60 * 1000;

async function main() {
  const { db } = await import("@/db/client");
  const { removeUnusedPhotos } = await import("@/db/photos");
  const { photoStore } = await import("@/storage/store");
  console.log(`${await removeUnusedPhotos(photoStore(), new Date(Date.now() - ONE_DAY))} unused photos deleted`);
  await db().$client.end(); // otherwise the script waits for the idle timeout
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
