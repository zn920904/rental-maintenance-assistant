import { env } from "@/config/env";
import { imageTypeOf } from "@/domain/image";
import { onlyAllow, route } from "@/http/handler";
import { Problem } from "@/http/problem";
import { checkViewLink, receiveUpload } from "@/storage/local";
import { photoStore } from "@/storage/store";

type Ctx = RouteContext<"/api/uploads/[...key]">;

// Development only: stands in for the photo bucket. With S3, the browser never comes here.
async function keyOf(ctx: Ctx) {
  if (env().PHOTO_STORE !== "local") throw new Problem("not_found");
  return (await ctx.params).key.join("/");
}

export const PUT = route(async (req, ctx: Ctx) => {
  await receiveUpload(req, env().PHOTO_DIR, await keyOf(ctx));
  return new Response(null, { status: 200 });
});

export const GET = route(async (req, ctx: Ctx) => {
  const key = await keyOf(ctx);
  checkViewLink(req, key);
  const bytes = await photoStore().read(key, Infinity);
  const type = bytes && imageTypeOf(bytes);
  if (!bytes || !type) throw new Problem("not_found");
  return new Response(new Uint8Array(bytes), { headers: { "content-type": type, "x-content-type-options": "nosniff" } });
});

export const { POST, PATCH, DELETE, OPTIONS } = onlyAllow("GET", "PUT");
