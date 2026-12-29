import * as z from "zod";
import { cleanText } from "@/domain/clean-text";
import { NotFoundError } from "@/domain/errors";
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_SIDE } from "@/domain/image";
import { ROOMS } from "@/domain/rooms";
import { CATEGORIES, MAX_DESCRIPTION } from "@/domain/types";
import { Problem } from "./problem";

export const MAX_BODY_BYTES = 64 * 1024;

const tenantText = z
  .string()
  .refine((s) => !s.includes("\0") && s.isWellFormed(), { error: "contains characters that cannot be stored", abort: true })
  .transform(cleanText)
  .pipe(z.string().min(1, "must not be empty").max(MAX_DESCRIPTION));

// Every answer is required: a missing answer must not look like "no".
const safetyAnswers = z.object({
  gas_smell: z.boolean(),
  flooding: z.boolean(),
  no_heat: z.boolean(),
  door_not_locking: z.boolean(),
  fire_or_electrical: z.boolean(),
});

// Postgres returns ids in lower case, but uuidgen on a Mac writes them in upper case.
const sameCaseId = z.uuid().toLowerCase();

export const ConversationBody = z.object({ unitId: z.uuid(), safety: safetyAnswers });

export const TurnBody = z.object({
  // Chosen by the client for every new message and sent again unchanged on a retry.
  clientMessageId: sameCaseId,
  text: tenantText,
});

const pixels = z.int().min(1).max(MAX_SIDE);
export const PhotoBody = z.object({
  type: z.enum(IMAGE_TYPES),
  bytes: z.int().min(1).max(MAX_IMAGE_BYTES),
  width: pixels,
  height: pixels,
});

export const ReportBody = z.object({
  unitId: z.uuid(),
  // Chosen by the client and sent again unchanged on a retry.
  clientRequestId: z.uuid(),
  // The conversation that prepared this report, if there was one
  conversationId: sameCaseId.optional(),
  // Uploaded in that conversation. The tenant decides which of them are sent.
  photoIds: z.array(sameCaseId).max(20).optional(),
  category: z.enum(CATEGORIES),
  room: z.enum(ROOMS).nullish(),
  description: tenantText,
  safety: safetyAnswers,
  sameAs: z.union([z.literal("none"), z.uuid()], 'must be a ticket id or "none"').optional(),
});

// The start names the window. It is compared as an instant, so any offset is fine.
export const HoldBody = z.object({ startsAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)) });
export const VisitBody = z.object({ holdId: sameCaseId });

// What the resident portal says about its user. Strict, so that a portal that sends more, such as
// a role, gets an error and not a surprise.
const oneLine = (max: number) =>
  z.string().trim().min(1).max(max).refine((s) => !/\p{Cc}/u.test(s) && s.isWellFormed(), "contains control characters");
export const HandoffBody = z.strictObject({ subject: oneLine(200), name: oneLine(200), unitId: sameCaseId.optional() });

// The id names one click and is sent again unchanged on a retry.
export const DispatchBody = z.object({ clientRequestId: sameCaseId });
export const OfferAnswerBody = z.object({ accept: z.boolean() });

export const CloseTicketBody = z.object({ status: z.enum(["resolved", "cancelled"]) });

// A malformed id cannot name anything, so answer 404 without a query.
export function idFrom(value: string, resource: "unit" | "ticket" | "conversation" | "photo" | "dispatch" | "offer") {
  if (!z.uuid().safeParse(value).success) throw new NotFoundError(resource);
  return value.toLowerCase();
}

export async function readBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const mediaType = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new Problem("unsupported_media_type", "send application/json");
  }

  const bytes = await readLimited(req, MAX_BODY_BYTES);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Problem("malformed_body", "body must be JSON encoded as UTF-8");
  }

  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new Problem("validation_failed", undefined, {
    errors: result.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
  });
}

// Counts while reading and stops early, so a large upload never fills the memory.
export async function readLimited(req: Request | Response, limit: number) {
  const tooLarge = () => new Problem("body_too_large", `the limit is ${limit} bytes`);
  if (Number(req.headers.get("content-length")) > limit) throw tooLarge();

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
