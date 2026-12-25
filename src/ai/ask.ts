import "server-only";
import { generateText, Output, type ModelMessage } from "ai";
import type * as z from "zod";
import { env } from "@/config/env";
import type { ChatModel } from "./model";
import type { Prompt } from "./prompts/compose";

export type Usage = { inputTokens?: number; outputTokens?: number };

type Question<T> = {
  prompt: Prompt;
  messages: ModelMessage[];
  schema: z.ZodType<T>;
  maxOutputTokens: number;
};

// One model call whose answer fits the schema. Throws if it does not fit.
export async function ask<T>(
  { model, ensureCredentials }: ChatModel,
  { prompt, messages, schema, maxOutputTokens }: Question<T>,
): Promise<{ output: T; usage: Usage }> {
  await ensureCredentials();
  const result = await generateText({
    model,
    instructions: prompt.text,
    messages,
    output: Output.object({ schema }),
    // Pinned: "auto" can change the mode when the model id changes.
    providerOptions: { amazonBedrock: { structuredOutputMode: "jsonTool" } },
    maxOutputTokens,
    maxRetries: 1,
    timeout: env().AI_TIMEOUT_MS,
  });
  const { inputTokens, outputTokens } = result.usage;
  return { output: result.output, usage: { inputTokens, outputTokens } };
}
