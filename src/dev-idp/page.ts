import type { Realm } from "@/auth/identity";
import { DEV_USERS } from "./users";

const escaped = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Only these go into the form. A "sub" in the address must not pick the person.
const KEPT = ["client_id", "redirect_uri", "response_type", "scope", "state", "nonce", "code_challenge", "code_challenge_method"];

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  // No other site may show this page inside its own and steer the clicks.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
};

const html = (status: number, content: string) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Development sign-in</title>
<style>body{font:1rem/1.5 system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem}button{display:block;width:100%;margin:.5rem 0;padding:.75rem;font:inherit;text-align:left}</style>
${content}</html>`,
    { status, headers: HEADERS },
  );

export const refusalPage = (reason: string) => html(400, `<h1>Sign-in refused</h1><p>${escaped(reason)}</p>`);

export function peoplePage(realm: Realm, params: URLSearchParams) {
  const hidden = KEPT.filter((name) => params.has(name)).map(
    (name) => `<input type="hidden" name="${name}" value="${escaped(params.get(name)!)}">`,
  );
  const people = DEV_USERS[realm].map(
    ({ sub, name, about }) => `<button name="sub" value="${sub}"><strong>${escaped(name)}</strong>, ${escaped(about)}</button>`,
  );
  // Sent to the address without its query, so state and challenge stay out of the log.
  return html(200, `<h1>Development sign-in: ${realm}</h1><p>These people are invented. There are no passwords.</p>
<form method="post" action="authorize">${hidden.join("")}${people.join("")}</form>`);
}
