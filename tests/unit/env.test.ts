import { expect, test } from "vitest";
import { parseEnv } from "@/config/env";

const DATABASE_URL = "postgres://u:p@localhost:5434/rental";

test("treats an empty value as unset", () => {
  expect(parseEnv({ DATABASE_URL, APP_ENV: "" }).APP_ENV).toBe("development");
});

test.each([
  ["an unknown environment", { DATABASE_URL, APP_ENV: "prod" }, "APP_ENV"],
  ["a missing database URL", {}, "DATABASE_URL"],
  ["the mock model in production", { DATABASE_URL, APP_ENV: "production" }, "AI_PROVIDER"],
  ["a missing identity provider in production", { DATABASE_URL, APP_ENV: "production" }, "TENANTS_ISSUER"],
  ["half an identity provider in development", { DATABASE_URL, STAFF_ISSUER: "https://id.example" }, "STAFF_CLIENT_ID"],
  ["the development secret in production", { DATABASE_URL, APP_ENV: "production" }, "AUTH_SECRET"],
  ["the development secret of the portal in production", { DATABASE_URL, APP_ENV: "production", PORTAL_SECRET: "for-development-only-portal-secret" }, "PORTAL_SECRET"],
  ["a short secret of the portal", { DATABASE_URL, PORTAL_SECRET: "short" }, "PORTAL_SECRET"],
  ["an address without https in production", { DATABASE_URL, APP_ENV: "production" }, "APP_URL"],
  ["a production build that does not say where it runs", { DATABASE_URL, NODE_ENV: "production" }, "APP_ENV"],
  ["the Claude API without a key", { DATABASE_URL, AI_PROVIDER: "anthropic" }, "ANTHROPIC_API_KEY"],
  ["an example instead of a key", { DATABASE_URL, AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "your-key-here" }, "ANTHROPIC_API_KEY"],
  [
    "a us. model called from Europe",
    { DATABASE_URL, AI_PROVIDER: "bedrock", AWS_REGION: "eu-west-1" },
    "BEDROCK_MODEL_ID",
  ],
  [
    "local photos in production",
    { DATABASE_URL, APP_ENV: "production", AI_PROVIDER: "bedrock" },
    "PHOTO_STORE",
  ],
  ["a photo bucket without a name", { DATABASE_URL, PHOTO_STORE: "s3" }, "PHOTO_BUCKET"],
  ["a fast clock in production", { DATABASE_URL, APP_ENV: "production", DISPATCH_TIME_SCALE: "0.01" }, "DISPATCH_TIME_SCALE"],
  ["a missing mail server in production", { DATABASE_URL, APP_ENV: "production" }, "MAIL_URL"],
  ["a mail server that is a web page", { DATABASE_URL, MAIL_URL: "https://mail.example" }, "MAIL_URL"],
  ["a URL without postgres://", { DATABASE_URL: "localhost:5434" }, "DATABASE_URL"],
])("rejects %s", (_name, source, key) => {
  expect(() => parseEnv(source)).toThrow(key);
});

test("a server outside development has no portal unless a secret is set", () => {
  expect(parseEnv({ DATABASE_URL }).PORTAL_SECRET).toBeDefined();
  const id = (realm: string) => ({ [`${realm}_ISSUER`]: "https://id.example", [`${realm}_CLIENT_ID`]: "c", [`${realm}_CLIENT_SECRET`]: "s" });
  const staging = {
    DATABASE_URL, APP_ENV: "staging", APP_URL: "https://app.example", AUTH_SECRET: "x".repeat(32), AI_PROVIDER: "bedrock",
    PHOTO_STORE: "s3", PHOTO_BUCKET: "b", MAIL_URL: "smtps://u:p@mail.example", ...id("TENANTS"), ...id("STAFF"),
  };
  expect(parseEnv(staging).PORTAL_SECRET).toBeUndefined();
});

test("a wrong key is not repeated in the error", () => {
  const source = { DATABASE_URL, AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "pasted-secret" };
  expect(() => parseEnv(source)).toThrow(/^(?![^]*pasted-secret)/);
});
