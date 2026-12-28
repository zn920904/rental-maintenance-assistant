import { env } from "@/config/env";
import { createHandoff } from "@/db/handoffs";
import { HANDOFF_SECONDS, pathOf } from "@/handoff/links";
import { hasCredentials } from "@/http/client-credentials";
import { onlyAllow, route } from "@/http/handler";
import { HandoffBody, readBody } from "@/http/input";
import { Problem } from "@/http/problem";

// The server of the resident portal exchanges what it knows about its user for a link.
// Facts go from server to server. The link carries none of them.
export const POST = route(async (req) => {
  const { APP_URL, PORTAL_SECRET } = env();
  if (!PORTAL_SECRET || !hasCredentials(req, "portal", PORTAL_SECRET)) {
    throw new Problem("client_unknown", "send the credentials of the portal with HTTP Basic");
  }
  const token = await createHandoff(await readBody(req, HandoffBody));
  return Response.json(
    { url: new URL(pathOf(token), APP_URL).href, expiresIn: HANDOFF_SECONDS },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
});

export const { GET, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("POST");
