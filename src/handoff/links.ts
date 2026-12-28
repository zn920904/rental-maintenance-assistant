import { createHash, randomBytes } from "node:crypto";

// Links with which the resident portal opens this app for a tenant it has already signed in.
// A link says nothing about anybody. It holds a random token that works once, for two minutes.

export const HANDOFF_SECONDS = 120;
// The start makes a token easy to find for secret scanners and log filters.
const TOKEN = /^rma_ho_[\w-]{43}$/;

export const newToken = () => `rma_ho_${randomBytes(32).toString("base64url")}`;
export const isToken = (value: unknown): value is string => typeof value === "string" && TOKEN.test(value);
// The database holds only this. Whoever reads it cannot open a link with it.
export const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
export const pathOf = (token: string) => `/handoff?${new URLSearchParams({ t: token })}`;

// "Ada Lindqvist" becomes "Ada L.": enough for Ada, and less for anybody else with the link.
export function shortName(name: string) {
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${Array.from(last)[0].toUpperCase()}.` : first;
}
