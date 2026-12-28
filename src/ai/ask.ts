import "server-only";
import {
  generateText,
  isStepCount,
  Output,
  parsePartialJson,
  streamText,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
} from "ai";
import type * as z from "zod";
import { env } from "@/config/env";
import type { ChatModel } from "./model";
import type { Prompt } from "./prompts/compose";

// The longest useful path is: look up tickets, then answer. One more step leaves room for a
// second lookup or a corrected mistake. Every step is a paid model call, the answer included.
const MAX_STEPS = 3;

export type Usage = {
  // Everything that was sent, including the part that came from the cache
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

// Receives the unfinished answer. It has not been checked against the schema.
export type Preview = {
  onPartial: (partial: unknown) => void;
  // The text so far was not the answer: the model went on to call a tool.
  onDiscard: () => void;
};

type Question<T> = {
  prompt: Prompt;
  messages: ModelMessage[];
  schema: z.ZodType<T>;
  maxOutputTokens: number;
  tools?: ToolSet;
  // Ends the call when nobody waits for the answer any more.
  signal?: AbortSignal;
  preview?: Preview;
};

type Answer<T> = { output: T; usage: Usage; steps: number; toolsUsed: string[] };

// One answer that fits the schema, possibly after some tool calls. Throws if it does not fit.
export async function ask<T>(
  { model, ensureCredentials }: ChatModel,
  { prompt, messages, schema, maxOutputTokens, tools, signal, preview }: Question<T>,
): Promise<Answer<T>> {
  const { AI_TIMEOUT_MS, AI_OUTPUT_MODE, AI_PROMPT_CACHE } = env();
  await ensureCredentials();
  // One limit for all steps together, because the tenant waits for all of them.
  const deadline = AbortSignal.timeout(AI_TIMEOUT_MS);
  const settings = {
    model,
    instructions: {
      role: "system" as const,
      content: prompt.text,
      // Marks the end of the part that is the same in every step: tools and instructions.
      // Only with tools: the next step reads the cache at once. A single call would pay extra
      // for writing it and usually never read it.
      providerOptions:
        tools && AI_PROMPT_CACHE !== "off"
          ? {
              amazonBedrock: { cachePoint: { type: "default" as const, ttl: AI_PROMPT_CACHE } },
              anthropic: { cacheControl: { type: "ephemeral" as const, ttl: AI_PROMPT_CACHE } },
            }
          : undefined,
    },
    messages,
    output: Output.object({ schema }),
    tools,
    stopWhen: isStepCount(MAX_STEPS),
    // Pinned: "auto" can change the mode when the model id changes.
    // Each service reads only its own options.
    providerOptions: {
      amazonBedrock: { structuredOutputMode: AI_OUTPUT_MODE },
      anthropic: { structuredOutputMode: AI_OUTPUT_MODE },
    },
    maxOutputTokens,
    maxRetries: 1,
    abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  };

  if (!preview) {
    const result = await generateText(settings);
    return answerOf(result.output, result.usage, result.steps);
  }

  let streamError: unknown;
  try {
    const result = streamText({
      ...settings,
      // Needed for two reasons: the default prints the whole request, with the tenant's words,
      // and result.output reports every failure as "no output".
      onError: ({ error }) => void (streamError ??= error),
    });
    let text = "";
    for await (const part of result.fullStream) {
      if (part.type === "start-step") text = "";
      if (part.type === "tool-call") preview.onDiscard();
      if (part.type === "text-delta") {
        text += part.text;
        preview.onPartial((await parsePartialJson(text)).value);
      }
    }
    return answerOf(...(await Promise.all([result.output, result.usage, result.steps])));
  } catch (err) {
    throw streamError ?? err;
  }
}

function answerOf<T>(
  output: T,
  { inputTokens, outputTokens, inputTokenDetails: cache }: LanguageModelUsage, // the sum of all steps
  steps: { toolResults: { toolName: string }[] }[],
): Answer<T> {
  // Results exist only for tools that ran. A rejected call can carry a name the model made up.
  const toolsUsed = steps.flatMap((step) => step.toolResults.map((r) => r.toolName));
  const usage = {
    inputTokens,
    outputTokens,
    cacheReadTokens: cache.cacheReadTokens ?? 0,
    cacheWriteTokens: cache.cacheWriteTokens ?? 0,
  };
  return { output, usage, steps: steps.length, toolsUsed };
}
