import { loadEnvConfig } from "@next/env";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { testDatabaseName } from "../test-database";

// Runs once before the database tests: create, migrate and empty the test database.
export async function setup() {
  loadEnvConfig(process.cwd());
  const url = process.env.DATABASE_URL!;
  const name = testDatabaseName(url);

  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  await using(adminUrl.href, async (admin) => {
    const { rowCount } = await admin.query("select from pg_database where datname = $1", [name]);
    if (!rowCount) await admin.query(`create database "${name}"`);
  });
  await using(url, async (client) => {
    await migrate(drizzle({ client }), { migrationsFolder: "drizzle" });
    await client.query("truncate properties cascade");
  });
}

async function using(connectionString: string, work: (client: Client) => Promise<void>) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
}
