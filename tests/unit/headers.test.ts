import { expect, test } from "vitest";
import nextConfig from "../../next.config";

test("no page can be framed, and the page with a token tells other sites only our name", async () => {
  const rules = await nextConfig.headers!();
  const headersOf = (path: string) =>
    Object.fromEntries(
      rules.filter(({ source }) => new RegExp(`^${source}$`).test(path)).flatMap(({ headers }) => headers.map((h) => [h.key, h.value])),
    );
  for (const path of ["/", "/sign-in", "/report/1", "/api/reports"]) {
    expect(headersOf(path)).toMatchObject({ "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" });
  }
  expect(headersOf("/handoff")).toMatchObject({ "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin" });
  expect(headersOf("/api/dev-idp/tenants/authorize")).toEqual({}); // it sets its own
});
