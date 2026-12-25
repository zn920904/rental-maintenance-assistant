import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, expect, test, vi } from "vitest";
import { describeForLog, onlyAllow, route } from "@/http/handler";

const request = (headers = {}) => new Request("http://test.local/api/x?name=1", { headers });

afterEach(() => {
  vi.restoreAllMocks();
});

test("an unexpected error reveals only the request id, and the log has the same id", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const failing = route(async () => {
    throw new Error("tenant text");
  });
  const res = await failing(request({ "x-request-id": "demo-1" }), {});
  const body = await res.json();
  expect(res.status).toBe(500);
  expect(body).toMatchObject({ requestId: "demo-1", instance: "/api/x" });
  expect(log.mock.calls[0][0]).toContain("[demo-1]");
  expect(JSON.stringify([body, log.mock.calls])).not.toContain("tenant text");
});

test("the log keeps identifiers and never what a tenant wrote", () => {
  const cause = Object.assign(new Error("duplicate"), { code: "23505", detail: "Key (x)=(secret)" });
  const params = ["leak\nat home, call me on 555-0100"];
  const logged = describeForLog(new DrizzleQueryError("insert into reports values ($1)", params, cause));
  expect(logged).toMatchObject({ name: "DrizzleQueryError", code: "23505" });
  expect(logged.stack?.length).toBeGreaterThan(0);
  expect(JSON.stringify(logged)).not.toMatch(/555-0100|secret/);
});

test("replaces a request id that could forge log lines", async () => {
  const res = await route(async () => new Response())(request({ "x-request-id": "a b [admin]" }), {});
  expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
});

test("a 405 lists the supported methods", async () => {
  const res = await onlyAllow("GET", "PATCH").DELETE(request());
  expect(res.status).toBe(405);
  expect(res.headers.get("allow")).toBe("GET, HEAD, PATCH, OPTIONS");
});
