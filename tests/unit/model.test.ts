import { afterEach, beforeEach, expect, test, vi } from "vitest";

const chain = vi.hoisted(() => ({ find: vi.fn() }));
vi.mock("@aws-sdk/credential-providers", () => ({ fromNodeProviderChain: () => chain.find }));

// Fresh modules for every test, because the settings and the model are kept after first use.
async function freshModel(provider: string) {
  vi.resetModules();
  vi.stubEnv("AI_PROVIDER", provider);
  return (await import("@/ai/model")).getChatModel;
}

beforeEach(() => {
  chain.find.mockReset();
  vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

test("the mock needs no credentials", async () => {
  const chat = await (await freshModel("mock"))();
  await chat.ensureCredentials();
  expect(chat.modelId).toBe("mock");
  expect(chain.find).not.toHaveBeenCalled();
});

test("creates the model once", async () => {
  const getChatModel = await freshModel("bedrock");
  expect(await getChatModel()).toBe(await getChatModel());
});

test("missing credentials keep their real error name", async () => {
  chain.find.mockRejectedValue(Object.assign(new Error("none"), { name: "CredentialsProviderError" }));
  const chat = await (await freshModel("bedrock"))();
  await expect(chat.ensureCredentials()).rejects.toMatchObject({
    reason: "no_credentials",
    details: { name: "CredentialsProviderError" },
  });
});

test("an API key replaces the credential chain", async () => {
  vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "key");
  const chat = await (await freshModel("bedrock"))();
  await chat.ensureCredentials();
  expect(chain.find).not.toHaveBeenCalled();
});
