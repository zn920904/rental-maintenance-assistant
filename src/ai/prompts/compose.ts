import { createHash } from "node:crypto";
import * as z from "zod";
import { BriefOutput, ModelOutput, PhotoOutput } from "../output";
import { FIND_TICKETS } from "../tools";
import { GROUND_RULES, IDENTITY, MARKER, TASKS, VOICES, type Audience, type Task } from "./modules";

const SCHEMAS = { intake: ModelOutput, brief: BriefOutput, photo: PhotoOutput } satisfies Record<Task, z.ZodType>;

const TOOLS: Record<Task, ToolText[]> = { intake: [FIND_TICKETS], brief: [], photo: [] };

type ToolText = { description: string; inputSchema: z.ZodType };
export type Prompt = { text: string; version: string };

// The version covers everything the model reads: the text, the output schema and the tools.
export function promptVersion(text: string, schema: z.ZodType, tools: ToolText[] = []) {
  const toolTexts = tools.map((t) => [t.description, z.toJSONSchema(t.inputSchema)]);
  const all = JSON.stringify([text, z.toJSONSchema(schema), ...toolTexts]);
  return createHash("sha256").update(all).digest("hex").slice(0, 8);
}

function compose(task: Task, audience: Audience): Prompt {
  const voice = VOICES[audience];
  // The marker first, then who, to whom, what to do, what never to do, how to sound.
  const text = [MARKER, IDENTITY, voice.audience, TASKS[task], GROUND_RULES, voice.style].join("\n\n");
  return { text, version: promptVersion(text, SCHEMAS[task], TOOLS[task]) };
}

export const PROMPTS = {
  tenant_intake: compose("intake", "tenant"),
  manager_brief: compose("brief", "manager"),
  vendor_brief: compose("brief", "vendor"),
  photo_reading: compose("photo", "server"),
} as const;
