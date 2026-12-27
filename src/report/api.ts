import * as z from "zod";
import { ROOMS } from "@/domain/rooms";
import { CATEGORIES, SEVERITIES } from "@/domain/types";

// What the page expects from the server. An answer of another shape is treated as a failure,
// for example when the page is older than the server.

const safety = z.object({
  gas_smell: z.boolean(),
  flooding: z.boolean(),
  no_heat: z.boolean(),
  door_not_locking: z.boolean(),
  fire_or_electrical: z.boolean(),
});

const report = z.object({
  category: z.enum(CATEGORIES).nullable(),
  room: z.enum(ROOMS).nullable(),
  description: z.string(),
  safety,
});
export type ReportDraft = z.infer<typeof report>;

const emergency = z.object({
  category: z.enum(CATEGORIES),
  safetyInstructions: z.array(z.string()),
  safety,
});
export type Emergency = z.infer<typeof emergency>;

export const Turn = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("question"), message: z.string(), quickReplies: z.array(z.string()) }),
  z.object({
    kind: z.literal("draft"),
    message: z.string(),
    relatedTicket: z.object({ id: z.string(), status: z.enum(["open", "resolved"]), openedAt: z.string() }).nullable(),
    report,
  }),
  z.object({ kind: z.literal("emergency"), safetyInstructions: z.array(z.string()), report }),
  z.object({ kind: z.literal("form"), report }),
]);
export type Turn = z.infer<typeof Turn>;

export const Started = z.object({ id: z.string(), emergency: emergency.nullable() });

export const Answer = z.object({ messageId: z.string(), turn: Turn });

const message = z.object({ id: z.string(), role: z.enum(["tenant", "assistant"]), text: z.string(), turn: Turn.nullable() });
export type Message = z.infer<typeof message>;
export const Conversation = z.object({ status: z.enum(["open", "reported"]), messages: z.array(message) });

export const PhotoPlace = z.object({
  id: z.string(),
  upload: z.object({ url: z.string(), method: z.literal("PUT"), headers: z.record(z.string(), z.string()) }),
});
export const StoredPhoto = z.object({ id: z.string(), status: z.literal("stored") });

export const PhotoReading = z.object({
  readable: z.boolean(),
  draftText: z.string().nullable(),
  emergency: emergency.nullable(),
});
export type PhotoReading = z.infer<typeof PhotoReading>;

export const Reported = z.object({
  safetyInstructions: z.array(z.string()),
  ticket: z.object({
    id: z.string(),
    severity: z.enum(SEVERITIES),
    deadlines: z.array(z.object({ kind: z.enum(["respond", "complete"]), dueAt: z.string() })),
  }),
});
export type Reported = z.infer<typeof Reported>;

const openTicket = z.object({ id: z.string(), openedAt: z.string() });
export type OpenTicket = z.infer<typeof openTicket>;

export const ProblemBody = z.object({
  type: z.string().transform((type) => type.split(":").at(-1) ?? ""),
  openTickets: z.array(openTicket).optional(),
});
