import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

// Brings the database to the newest version. Runs before a new version of the app starts, in the same
// image. On a laptop, "pnpm db:migrate" does the same.
const LOCK = 7_240_013; // any number, as long as nothing else uses it

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const client = new Client({ connectionString, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    // Two deployments at the same moment go one after another. The lock ends with the connection.
    await client.query("select pg_advisory_lock($1)", [LOCK]);
    await migrate(drizzle({ client }), { migrationsFolder: "drizzle" });
    console.log("migrate: the database is up to date");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  // Not the whole error: it can hold the address of the database.
  const { code, message } = err as { code?: string; message?: string };
  console.error("migrate failed:", code ?? message);
  process.exit(1);
});
