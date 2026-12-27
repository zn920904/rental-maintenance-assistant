import "server-only";
import * as z from "zod";

const EnvSchema = z
  .object({
    APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" }),
    AI_PROVIDER: z.enum(["bedrock", "mock"]).default("mock"),
    AWS_REGION: z.string().min(1).default("us-west-2"),
    BEDROCK_MODEL_ID: z.string().min(1).default("us.anthropic.claude-haiku-4-5-20251001-v1:0"),
    // Short, because the tenant can continue with the plain form.
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    // jsonTool: reliable, but the answer arrives in one piece. outputFormat: arrives word by word,
    // but not every model follows the schema as well.
    AI_OUTPUT_MODE: z.enum(["jsonTool", "outputFormat"]).default("jsonTool"),
    // How long Bedrock keeps the fixed start of an intake request. Ignored below the model's minimum size.
    AI_PROMPT_CACHE: z.enum(["off", "5m", "1h"]).default("5m"),
    // Shows manager and vendor briefs and photos without a sign-in.
    STAFF_PREVIEW: z.stringbool().default(false),
    PHOTO_STORE: z.enum(["local", "s3"]).default("local"),
    PHOTO_BUCKET: z.string().optional(),
    PHOTO_DIR: z.string().default(".data/photos"),
  })
  .superRefine((env, ctx) => {
    const reject = (key: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [key], message });
    if (env.APP_ENV !== "development" && env.AI_PROVIDER === "mock") {
      reject("AI_PROVIDER", `must be "bedrock" when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.APP_ENV !== "development" && env.STAFF_PREVIEW) {
      reject("STAFF_PREVIEW", `not allowed when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.APP_ENV !== "development" && env.PHOTO_STORE === "local") {
      reject("PHOTO_STORE", `must be "s3" when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.PHOTO_STORE === "s3" && !env.PHOTO_BUCKET) reject("PHOTO_BUCKET", "is needed with PHOTO_STORE=s3");
    // A "us." or "eu." model id works only from a region in that geography.
    const geography = env.BEDROCK_MODEL_ID.match(/^(us|eu)\./)?.[1];
    if (env.AI_PROVIDER === "bedrock" && geography && !env.AWS_REGION.startsWith(`${geography}-`)) {
      reject("BEDROCK_MODEL_ID", `a "${geography}." model can't be called from ${env.AWS_REGION}`);
    }
  });
export type Env = z.infer<typeof EnvSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  // "KEY=" means "not set", so drop empty strings before defaults are applied.
  const values = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  const result = EnvSchema.safeParse(values);
  if (!result.success) throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  return result.data;
}

let cached: Env | undefined;

// Validated on first use, so a build needs no secrets. Start-up calls it once.
export const env = () => (cached ??= parseEnv(process.env));
