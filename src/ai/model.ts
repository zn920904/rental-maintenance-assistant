import "server-only";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import type { LanguageModel } from "ai";
import { env } from "@/config/env";
import { AiCallError } from "./errors";

export type ChatModel = {
  model: LanguageModel;
  modelId: string;
  ensureCredentials: () => Promise<void>;
};

let cached: Promise<ChatModel> | undefined;

// Created once per process, so the credential cache is reused. A failure is not remembered.
export function getChatModel(): Promise<ChatModel> {
  cached ??= createChatModel().catch((err) => {
    cached = undefined;
    throw err;
  });
  return cached;
}

async function createChatModel(): Promise<ChatModel> {
  const { AI_PROVIDER, ANTHROPIC_API_KEY, ANTHROPIC_MODEL_ID, AWS_REGION, BEDROCK_MODEL_ID } = env();
  if (AI_PROVIDER === "mock") {
    const { createMockModel, MOCK_MODEL_ID } = await import("./mock");
    return { model: createMockModel(), modelId: MOCK_MODEL_ID, ensureCredentials: async () => {} };
  }

  if (AI_PROVIDER === "anthropic") {
    // The address is fixed. Otherwise a variable of another tool could send tenants' words elsewhere.
    const anthropic = createAnthropic({ apiKey: ANTHROPIC_API_KEY, baseURL: "https://api.anthropic.com/v1" });
    return { model: anthropic(ANTHROPIC_MODEL_ID), modelId: ANTHROPIC_MODEL_ID, ensureCredentials: async () => {} };
  }

  const credentials = fromNodeProviderChain();
  const bedrock = createAmazonBedrock({ region: AWS_REGION, credentialProvider: credentials });
  return {
    model: bedrock(BEDROCK_MODEL_ID),
    modelId: BEDROCK_MODEL_ID,
    // Resolved before the call, because the provider hides the real credential error.
    ensureCredentials: async () => {
      // With this variable set, the provider uses an API key instead of the chain.
      if (process.env.AWS_BEARER_TOKEN_BEDROCK?.trim()) return;
      try {
        await credentials();
      } catch (err) {
        const name = err instanceof Error ? err.name : typeof err;
        throw new AiCallError("no_credentials", { name });
      }
    },
  };
}
