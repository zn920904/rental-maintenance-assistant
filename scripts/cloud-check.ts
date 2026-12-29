import { randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { env } from "@/config/env";
import { createS3Store } from "@/storage/s3";

// Load the .env files before the settings are read.
loadEnvConfig(process.cwd(), true);

// Tries what tests with a fake server cannot prove: that the real storage and the real identity
// providers do what this app relies on. Leaves nothing behind.

let failed = false;
function check(name: string, ok: boolean, found?: unknown) {
  console.log(`${ok ? "OK   " : "FAIL "} ${name}${ok || found === undefined ? "" : ` (found ${String(found)})`}`);
  failed ||= !ok;
}

async function storage(bucket: string, region: string, appUrl: string) {
  const store = createS3Store({ bucket, region });
  const key = `check/${randomUUID()}`;
  const photo = new Uint8Array([1, 2, 3, 4]);
  const { url, method, headers } = await store.uploadLink(key, { type: "image/png", bytes: photo.length });
  const put = async (body: Uint8Array<ArrayBuffer>, change = {}) => (await fetch(url, { method, headers: { ...headers, ...change }, body })).status;

  try {
    check("a missing photo is missing, not forbidden", (await store.read(key, 10)) === null);
    check("a longer file is refused", (await put(new Uint8Array(5))) === 403);
    check("another type is refused", (await put(photo, { "content-type": "text/html" })) === 403);
    const first = await put(photo);
    check("the announced file is accepted", first === 200, first);
    const second = await put(photo);
    check("the same link cannot replace it", second === 412, second);
    check("the app reads the same bytes", Buffer.from((await store.read(key, 10)) ?? []).equals(photo));
    check("a link shows it", (await fetch(await store.viewLink(key))).status === 200);
    const stranger = (await fetch(new URL(url).origin + new URL(url).pathname)).status;
    check("without a link it is refused", stranger === 403, stranger);
  } finally {
    await store.remove(key);
  }
  check("a deleted photo is gone", (await store.read(key, 10)) === null);

  const mayUpload = async (origin: string) =>
    (
      await fetch(url, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "PUT", "access-control-request-headers": "content-type,if-none-match" },
      })
    ).ok;
  check("a page of this app may upload", await mayUpload(new URL(appUrl).origin));
  check("a page of another site may not", !(await mayUpload("https://other.example")));
}

async function signIn(realm: string, issuer: string, clientId: string, appUrl: string) {
  const res = await fetch(`${issuer}/.well-known/openid-configuration`);
  const found = res.ok ? ((await res.json()) as { issuer: string; authorization_endpoint: string }) : null;
  check(`${realm}: the provider describes itself`, found?.issuer === issuer, found?.issuer ?? res.status);
  if (!found) return;
  const open = async (redirect: string) => {
    const url = new URL(found.authorization_endpoint);
    const values = { client_id: clientId, response_type: "code", scope: "openid profile email", redirect_uri: redirect, state: "check" };
    for (const [name, value] of Object.entries(values)) url.searchParams.set(name, value);
    const page = await fetch(url);
    return page.ok && !new URL(page.url).pathname.startsWith("/error");
  };
  check(`${realm}: the sign-in page opens for this app`, await open(`${appUrl}/api/auth/callback/${realm}`));
  check(`${realm}: but not for another site`, !(await open(`https://other.example/api/auth/callback/${realm}`)));
}

async function main() {
  const { PHOTO_BUCKET, AWS_REGION, APP_URL, TENANTS_ISSUER, TENANTS_CLIENT_ID, STAFF_ISSUER, STAFF_CLIENT_ID } = env();
  if (!PHOTO_BUCKET || !TENANTS_ISSUER || !TENANTS_CLIENT_ID || !STAFF_ISSUER || !STAFF_CLIENT_ID) {
    throw new Error("the settings of the cloud are missing. Run: pnpm cloud check");
  }
  await storage(PHOTO_BUCKET, AWS_REGION, APP_URL);
  await signIn("tenants", TENANTS_ISSUER, TENANTS_CLIENT_ID, APP_URL);
  await signIn("staff", STAFF_ISSUER, STAFF_CLIENT_ID, APP_URL);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  // Not the whole error: an address can hold a signature.
  console.error("cloud check failed:", err instanceof Error ? err.message : "unknown error");
  process.exit(1);
});
