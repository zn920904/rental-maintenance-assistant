import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { describeForLog } from "@/http/handler";

const headers = { "Cache-Control": "no-store" };

// Can this instance do real work? For monitoring and deploy checks.
export async function GET() {
  try {
    await db().execute(sql`select 1`);
    return Response.json({ status: "ok", database: "ok" }, { headers });
  } catch (err) {
    console.error("status: database check failed:", describeForLog(err).code ?? "unknown error");
    return Response.json({ status: "error", database: "unreachable" }, { status: 503, headers });
  }
}
