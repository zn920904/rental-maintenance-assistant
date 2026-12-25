// Is the process alive? It does not check the database: a restart would not repair one.
export function GET() {
  return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
