import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "@/config/env";
import * as schema from "./schema";

// Hot reload runs this module again; globalThis keeps a single pool.
const store = globalThis as unknown as { rentalPool?: Pool };

function connect() {
  store.rentalPool ??= new Pool({
    connectionString: env().DATABASE_URL,
    max: 10,
    connectionTimeoutMillis: 5_000, // the default waits forever
  }).on("error", (err) => {
    // Without a listener, a dropped idle connection ends the process.
    console.error("db pool:", (err as { code?: string }).code ?? "unknown error");
  });
  return drizzle({ client: store.rentalPool, schema });
}

let database: ReturnType<typeof connect> | undefined;

export const db = () => (database ??= connect());
export type Tx = Parameters<Parameters<ReturnType<typeof connect>["transaction"]>[0]>[0];
