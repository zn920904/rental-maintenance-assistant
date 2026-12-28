import * as z from "zod";
import { CATEGORIES, TRIGGERS } from "@/domain/types";

// What the model may answer to a tenant. It reports facts; it has no field for severity, deadlines or cost,
// because rules decide those.

const problem = z.string().trim().min(1).max(300).describe("The problem in one plain sentence");

export const QuestionTurn = z.object({
  kind: z.literal("question"),
  message: z.string().trim().min(1).max(400).describe("What to ask the tenant, in the tenant's language"),
  quickReplies: z
    .array(z.string().trim().min(1).max(40))
    .max(4)
    .describe("Up to 4 short answers to tap; empty if free text is better"),
});

export const DraftTurn = z.object({
  // No message: what a tenant reads next to a draft is written by us. Every model text here claimed
  // sooner or later that something had been sent.
  kind: z.literal("draft"),
  category: z.enum(CATEGORIES).describe("The trade that is needed; other if none fits"),
  // Required and nullable: models skip optional fields, but null is an explicit answer.
  // Not an enum: "Kitchen" would then cost the tenant the whole draft. The server corrects it.
  room: z.string().max(100).nullable().describe("The room, exactly as listed in the instructions, or null"),
  problem,
  // Generous: a wrong ref is dropped later and must not cost the tenant the whole draft.
  relatedTicket: z
    .string()
    .max(100)
    .nullable()
    .describe("The ref of a found ticket that seems to be about the same problem, or null"),
});

export const EmergencyTurn = z.object({
  // No message either: tenants see reviewed safety advice only.
  kind: z.literal("emergency"),
  trigger: z.enum(TRIGGERS).describe("The danger the tenant described"),
  problem,
});

// z.union becomes "anyOf", which every structured-output mode accepts;
// z.discriminatedUnion would become "oneOf".
export const ModelTurn = z.union([QuestionTurn, DraftTurn, EmergencyTurn]);
export type ModelTurn = z.infer<typeof ModelTurn>;

// A tool schema must be an object at the top level.
export const ModelOutput = z.object({ turn: ModelTurn });

export const BriefOutput = z.object({
  headline: z.string().trim().min(1).max(120).describe("The problem and where it is, in one line"),
  summary: z.string().trim().min(1).max(800).describe("What was reported, in a few sentences"),
  openQuestions: z
    .array(z.string().trim().min(1).max(160))
    .max(4)
    .describe("Facts to find out before or during the visit; empty if nothing is missing"),
});
export type BriefOutput = z.infer<typeof BriefOutput>;

const printed = (what: string) =>
  z.string().trim().min(1).max(60).nullable().describe(`${what}, character by character as printed, or null`);

// What a photo shows. Like the turns above, it has no field for severity, cause or cost.
export const PhotoOutput = z.object({
  readable: z.boolean().describe("false if the photo is too blurry, dark or cropped to describe"),
  summary: z.string().trim().min(1).max(300).nullable().describe("What looks broken or wrong, or null"),
  danger: z.enum(TRIGGERS).nullable().describe("The danger that is visible, or null"),
  brand: printed("The brand on a label"),
  model: printed("The model number on a label"),
  serial: printed("The serial number on a label"),
  errorCode: printed("The error code on a display"),
});
export type PhotoOutput = z.infer<typeof PhotoOutput>;
