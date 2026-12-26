import * as z from "zod";
import { NotFoundError } from "@/domain/errors";
import { ROOMS } from "@/domain/rooms";
import { BRIEF_AUDIENCES, CATEGORIES, MAX_DESCRIPTION } from "@/domain/types";
import { Problem } from "./problem";

export const MAX_BODY_BYTES = 64 * 1024;

const tenantText = z
  .string()
  .trim()
  .min(1, "must not be empty")
  .max(MAX_DESCRIPTION)
  .refine((s) => !s.includes("\0") && s.isWellFormed(), "contains characters that cannot be stored");

// Every answer is required: a missing answer must not look like "no".
const safetyAnswers = z.object({
  gas_smell: z.boolean(),
  flooding: z.boolean(),
  no_heat: z.boolean(),
  door_not_locking: z.boolean(),
  fire_or_electrical: z.boolean(),
});

export const IntakeBody = z.object({
  unitId: z.uuid(),
  safety: safetyAnswers,
  // Generous: refusing a long conversation could hide an emergency in its last message.
  messages: z
    .array(z.object({ role: z.enum(["tenant", "assistant"]), text: tenantText }))
    .min(1)
    .max(200)
    .refine((list) => list.at(-1)?.role === "tenant", "the last message must be from the tenant"),
});

export const ReportBody = z.object({
  unitId: z.uuid(),
  // Chosen by the client and sent again unchanged on a retry.
  clientRequestId: z.uuid(),
  category: z.enum(CATEGORIES),
  room: z.enum(ROOMS).nullish(),
  description: tenantText,
  safety: safetyAnswers,
  sameAs: z.union([z.literal("none"), z.uuid()], 'must be a ticket id or "none"').optional(),
});

export const CloseTicketBody = z.object({ status: z.enum(["resolved", "cancelled"]) });

// A malformed id cannot name a ticket, so answer 404 without a query.
export function ticketIdFrom(value: string) {
  if (!z.uuid().safeParse(value).success) throw new NotFoundError("ticket");
  return value.toLowerCase();
}

export function audienceFrom(req: Request) {
  const result = z.enum(BRIEF_AUDIENCES).safeParse(new URL(req.url).searchParams.get("audience"));
  if (result.success) return result.data;
  throw new Problem("validation_failed", undefined, {
    errors: [{ field: "audience", message: `must be one of ${BRIEF_AUDIENCES.join(", ")}` }],
  });
}

export async function readBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const mediaType = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new Problem("unsupported_media_type", "send application/json");
  }

  const bytes = await readLimited(req);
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
async function readLimited(req: Request) {
  const tooLarge = () => new Problem("body_too_large", `the limit is ${MAX_BODY_BYTES} bytes`);
  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) throw tooLarge();

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
