import { REALMS } from "@/auth/identity";
import { env } from "@/config/env";
import { peoplePage, refusalPage } from "@/dev-idp/page";
import {
  DEV_CLIENT,
  devIdpEnabled,
  devIssuer,
  discovery,
  exchangeCode,
  grantCode,
  publicKeys,
  redirectUri,
  refusalOf,
} from "@/dev-idp/provider";
import { hasCredentials } from "@/http/client-credentials";
import { onlyAllow, route } from "@/http/handler";
import { MAX_BODY_BYTES, readLimited } from "@/http/input";
import { Problem } from "@/http/problem";

type Ctx = RouteContext<"/api/dev-idp/[realm]/[...path]">;

// The endpoints of the identity provider for development. Anywhere else they do not exist.
async function at(ctx: Ctx) {
  if (!devIdpEnabled()) throw new Problem("not_found");
  const { realm: name, path } = await ctx.params;
  const realm = REALMS.find((r) => r === name);
  if (!realm) throw new Problem("not_found");
  const { APP_URL } = env();
  return { realm, path: path.join("/"), issuer: devIssuer(APP_URL, realm), redirect: redirectUri(APP_URL, realm) };
}

const noStore = { headers: { "Cache-Control": "no-store" } };

export const GET = route(async (req, ctx: Ctx) => {
  const { realm, path, issuer, redirect } = await at(ctx);
  if (path === ".well-known/openid-configuration") return Response.json(discovery(issuer));
  if (path === "jwks") return Response.json(await publicKeys(), noStore);
  if (path === "userinfo") return Response.json({ error: "invalid_token" }, { status: 401, ...noStore });
  if (path !== "authorize") throw new Problem("not_found");
  const params = new URL(req.url).searchParams;
  // Shown and not sent back, because the address to send it to is what cannot be trusted.
  const refusal = refusalOf(params, redirect);
  return refusal ? refusalPage(refusal) : peoplePage(realm, params);
});

export const POST = route(async (req, ctx: Ctx) => {
  const { realm, path, issuer, redirect } = await at(ctx);
  if (path !== "authorize" && path !== "token") throw new Problem("not_found");
  const form = new URLSearchParams((await readLimited(req, MAX_BODY_BYTES)).toString("utf8"));
  if (path === "authorize") {
    const back = refusalOf(form, redirect) ? null : grantCode(realm, form, issuer);
    return back ? new Response(null, { status: 303, headers: { Location: back } }) : refusalPage("this request is not valid");
  }
  if (!hasCredentials(req, DEV_CLIENT.id, DEV_CLIENT.secret)) return Response.json({ error: "invalid_client" }, { status: 401, ...noStore });
  const idToken = await exchangeCode(realm, form, issuer);
  if (!idToken) return Response.json({ error: "invalid_grant" }, { status: 400, ...noStore });
  // The protocol requires an access token, but it opens nothing here.
  return Response.json({ access_token: "unused", token_type: "Bearer", expires_in: 300, id_token: idToken }, noStore);
});

export const { PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET", "POST");
