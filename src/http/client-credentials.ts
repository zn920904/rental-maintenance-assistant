import { createHash, timingSafeEqual } from "node:crypto";

// Hashed first, so the comparison takes the same time for every wrong text, whatever its length.
export function sameText(a: string, b: string) {
  const [x, y] = [a, b].map((text) => createHash("sha256").update(text).digest());
  return timingSafeEqual(x, y);
}

// Another server introduces itself with HTTP Basic.
export function hasCredentials(req: Request, id: string, secret: string) {
  const expected = `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
  return sameText(req.headers.get("authorization") ?? "", expected);
}
