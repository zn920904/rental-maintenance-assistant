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
  ["an address without https in production", { DATABASE_URL, APP_ENV: "production" }, "APP_URL"],
  ["a production build that does not say where it runs", { DATABASE_URL, NODE_ENV: "production" }, "APP_ENV"],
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
  ["a URL without postgres://", { DATABASE_URL: "localhost:5434" }, "DATABASE_URL"],
])("rejects %s", (_name, source, key) => {
  expect(() => parseEnv(source)).toThrow(key);
});
