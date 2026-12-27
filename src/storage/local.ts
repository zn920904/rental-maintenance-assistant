import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Problem } from "@/http/problem";
import { readLimited } from "@/http/input";
import { LINK_SECONDS, type PhotoStore } from "./store";

// Plays the part of the bucket on a developer's machine and refuses what S3 would refuse.
// Not a secret: outside of development the environment does not allow this store.
const SIGNING_TEXT = "local development only";

const signatureOf = (parts: (string | number)[]) =>
  createHmac("sha256", SIGNING_TEXT).update(JSON.stringify(parts)).digest("hex");

function link(method: "GET" | "PUT", key: string, type = "", bytes = 0) {
  const expires = Math.floor(Date.now() / 1000) + LINK_SECONDS;
  const query = new URLSearchParams({
    type,
    bytes: String(bytes),
    expires: String(expires),
    signature: signatureOf([method, key, type, String(bytes), String(expires)]),
  });
  return `/api/uploads/${key}?${query}`;
}

// What a link allows, or an error if it was changed or is too old
function permissionOf(req: Request, key: string) {
  const { searchParams } = new URL(req.url);
  const get = (name: string) => searchParams.get(name) ?? "";
  const expected = Buffer.from(signatureOf([req.method, key, get("type"), get("bytes"), get("expires")]));
  const given = Buffer.from(get("signature"));
  const valid = given.length === expected.length && timingSafeEqual(given, expected);
  if (!valid || Number(get("expires")) * 1000 < Date.now()) throw new Problem("link_refused");
  return { type: get("type"), bytes: Number(get("bytes")) };
}

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException).code;

export function createLocalStore(dir: string): PhotoStore {
  const fileOf = (key: string) => path.join(dir, key);
  return {
    async uploadLink(key, { type, bytes }) {
      return { url: link("PUT", key, type, bytes), method: "PUT", headers: { "content-type": type, "if-none-match": "*" } };
    },
    async viewLink(key) {
      return link("GET", key);
    },
    async read(key) {
      return readFile(fileOf(key)).catch((err) => {
        if (codeOf(err) === "ENOENT") return null;
        throw err;
      });
    },
    async remove(key) {
      await rm(fileOf(key), { force: true });
    },
  };
}

// The two requests that a browser would send to the bucket.
export async function receiveUpload(req: Request, dir: string, key: string) {
  const { type, bytes } = permissionOf(req, key);
  const body = await readLimited(req, bytes);
  if (req.headers.get("content-type") !== type || body.length !== bytes) throw new Problem("link_refused");
  const file = path.join(dir, key);
  await mkdir(path.dirname(file), { recursive: true });
  // "wx" fails if the file exists: one link, one upload.
  await writeFile(file, body, { flag: "wx" }).catch((err) => {
    throw codeOf(err) === "EEXIST" ? new Problem("already_uploaded") : err;
  });
}

export function checkViewLink(req: Request, key: string) {
  permissionOf(req, key);
}
