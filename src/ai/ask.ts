import "server-only";
import { generateText, Output, streamText, type ModelMessage } from "ai";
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
  // Ends the call when nobody waits for the answer any more.
  signal?: AbortSignal;
  // Receives the unfinished answer again and again. It has not been checked against the schema.
  onPartial?: (partial: unknown) => void;
};

// One model call whose answer fits the schema. Throws if it does not fit.
export async function ask<T>(
  { model, ensureCredentials }: ChatModel,
  { prompt, messages, schema, maxOutputTokens, signal, onPartial }: Question<T>,
): Promise<{ output: T; usage: Usage }> {
  const { AI_TIMEOUT_MS, AI_OUTPUT_MODE } = env();
  await ensureCredentials();
  const deadline = AbortSignal.timeout(AI_TIMEOUT_MS);
  const settings = {
    model,
    instructions: prompt.text,
    messages,
    output: Output.object({ schema }),
    // Pinned: "auto" can change the mode when the model id changes.
    providerOptions: { amazonBedrock: { structuredOutputMode: AI_OUTPUT_MODE } },
    maxOutputTokens,
    maxRetries: 1,
    abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  };

  let streamError: unknown;
  try {
    if (!onPartial) {
      const { output, usage } = await generateText(settings);
      return { output, usage: tokens(usage) };
    }
    const result = streamText({
      ...settings,
      // Needed for two reasons: the default prints the whole request, with the tenant's words,
      // and result.output reports every failure as "no output".
      onError: ({ error }) => void (streamError ??= error),
    });
    for await (const partial of result.partialOutputStream) onPartial(partial);
    const [output, usage] = await Promise.all([result.output, result.usage]);
    return { output, usage: tokens(usage) };
  } catch (err) {
    throw streamError ?? err;
  }
}

const tokens = ({ inputTokens, outputTokens }: Usage): Usage => ({ inputTokens, outputTokens });
