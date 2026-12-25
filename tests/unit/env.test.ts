import { expect, test } from "vitest";
import { parseEnv } from "@/config/env";

const DATABASE_URL = "postgres://u:p@localhost:5434/rental";

test("treats an empty value as unset", () => {
  expect(parseEnv({ DATABASE_URL, APP_ENV: "" }).APP_ENV).toBe("development");
});

test.each([
  ["an unknown environment", { DATABASE_URL, APP_ENV: "prod" }, "APP_ENV"],
  ["a missing database URL", {}, "DATABASE_URL"],
  ["a URL without postgres://", { DATABASE_URL: "localhost:5434" }, "DATABASE_URL"],
])("rejects %s", (_name, source, key) => {
  expect(() => parseEnv(source)).toThrow(key);
});
