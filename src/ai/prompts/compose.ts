import { createHash } from "node:crypto";
import * as z from "zod";
import { BriefOutput, ModelOutput } from "../output";
import { GROUND_RULES, IDENTITY, TASKS, VOICES, type Audience, type Task } from "./modules";

const SCHEMAS = { intake: ModelOutput, brief: BriefOutput } satisfies Record<Task, z.ZodType>;

export type Prompt = { text: string; version: string };

// The version covers the text and the output schema, because the model reads both.
export const promptVersion = (text: string, schema: z.ZodType) =>
  createHash("sha256").update(JSON.stringify([text, z.toJSONSchema(schema)])).digest("hex").slice(0, 8);

function compose(task: Task, audience: Audience): Prompt {
  const voice = VOICES[audience];
  // Who, to whom, what to do, what never to do, how to sound.
  const text = [IDENTITY, voice.audience, TASKS[task], GROUND_RULES, voice.style].join("\n\n");
  return { text, version: promptVersion(text, SCHEMAS[task]) };
}

export const PROMPTS = {
  tenant_intake: compose("intake", "tenant"),
  manager_brief: compose("brief", "manager"),
  vendor_brief: compose("brief", "vendor"),
} as const;
