import "server-only";
import * as z from "zod";

const DEV_SECRET = "for-development-only-never-anywhere-else";

const DEV_PORTAL_SECRET = "for-development-only-portal-secret";

// The mail catcher of docker-compose.yml
const DEV_MAIL_URL = "smtp://localhost:1025";

const EnvSchema = z
  .object({
    APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
    // Where users open the app. Sign-in addresses are built from it.
    APP_URL: z.url({ protocol: /^https?$/, error: "must be the address of the app" }).default("http://localhost:3001"),
    // Encrypts the session cookies
    AUTH_SECRET: z.string().min(32).default(DEV_SECRET),
    // Two OpenID Connect providers. In development they may be missing.
    TENANTS_ISSUER: z.url().optional(),
    TENANTS_CLIENT_ID: z.string().optional(),
    TENANTS_CLIENT_SECRET: z.string().optional(),
    STAFF_ISSUER: z.url().optional(),
    STAFF_CLIENT_ID: z.string().optional(),
    STAFF_CLIENT_SECRET: z.string().optional(),
    // The claim of a staff token that holds "manager" or "vendor"
    STAFF_ROLE_CLAIM: z.string().default("role"),
    // With this the resident portal proves that it is the portal. Whoever has it can open the app as
    // any tenant. Without it, no links are given out.
    PORTAL_SECRET: z.string().min(32).optional(),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" }),
    AI_PROVIDER: z.enum(["anthropic", "bedrock", "mock"]).default("mock"),
    ANTHROPIC_API_KEY: z.string().optional(),
    ANTHROPIC_MODEL_ID: z.string().min(1).default("claude-haiku-4-5-20251001"),
    AWS_REGION: z.string().min(1).default("us-west-2"),
    BEDROCK_MODEL_ID: z.string().min(1).default("us.anthropic.claude-haiku-4-5-20251001-v1:0"),
    // Short, because the tenant can continue with the plain form.
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    // jsonTool: reliable, but the answer arrives in one piece. outputFormat: arrives word by word,
    // but not every model follows the schema as well.
    AI_OUTPUT_MODE: z.enum(["jsonTool", "outputFormat"]).default("jsonTool"),
    // How long the service keeps the fixed start of an intake request. Ignored below the model's minimum size.
    AI_PROMPT_CACHE: z.enum(["off", "5m", "1h"]).default("5m"),
    // How fast the clock of the search for a company runs. With 0.01, ten minutes last six seconds.
    DISPATCH_TIME_SCALE: z.coerce.number().positive().max(1).default(1),
    // An SMTP server, with user and password in the address
    MAIL_URL: z.url({ protocol: /^smtps?$/, error: "must be an smtp:// or smtps:// address" }).default(DEV_MAIL_URL),
    MAIL_FROM: z.email().default("repairs@rental.example"),
    PHOTO_STORE: z.enum(["local", "s3"]).default("local"),
    PHOTO_BUCKET: z.string().optional(),
    PHOTO_DIR: z.string().default(".data/photos"),
  })
  .superRefine((env, ctx) => {
    const reject = (key: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [key], message });
    if (env.APP_ENV !== "development" && env.AI_PROVIDER === "mock") {
      reject("AI_PROVIDER", `must be "anthropic" or "bedrock" when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.AI_PROVIDER === "anthropic" && !env.ANTHROPIC_API_KEY?.startsWith("sk-ant-")) {
      reject("ANTHROPIC_API_KEY", 'must be a key of the Claude API, which starts with "sk-ant-"');
    }
    for (const realm of ["TENANTS", "STAFF"] as const) {
      const keys = [`${realm}_ISSUER`, `${realm}_CLIENT_ID`, `${realm}_CLIENT_SECRET`] as const;
      const missing = keys.filter((key) => !env[key]);
      // Half a provider would silently bring back the test users.
      const needed = env.APP_ENV !== "development" || missing.length < keys.length;
      if (needed) for (const key of missing) reject(key, "is needed to sign in");
    }
    if (env.APP_ENV !== "development" && env.AUTH_SECRET === DEV_SECRET) {
      reject("AUTH_SECRET", `must be set when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.APP_ENV !== "development" && env.PORTAL_SECRET === DEV_PORTAL_SECRET) {
      reject("PORTAL_SECRET", `must be another one when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.APP_ENV !== "development" && !env.APP_URL.startsWith("https:")) {
      reject("APP_URL", `must start with https: when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.APP_ENV !== "development" && env.PHOTO_STORE === "local") {
      reject("PHOTO_STORE", `must be "s3" when APP_ENV is ${env.APP_ENV}`);
    }
    // Without it, nobody would hear about an emergency, and nothing would say so.
    if (env.APP_ENV !== "development" && env.MAIL_URL === DEV_MAIL_URL) reject("MAIL_URL", `must be set when APP_ENV is ${env.APP_ENV}`);
    if (env.APP_ENV !== "development" && env.DISPATCH_TIME_SCALE !== 1) {
      reject("DISPATCH_TIME_SCALE", `must be 1 when APP_ENV is ${env.APP_ENV}`);
    }
    if (env.PHOTO_STORE === "s3" && !env.PHOTO_BUCKET) reject("PHOTO_BUCKET", "is needed with PHOTO_STORE=s3");
    // A "us." or "eu." model id works only from a region in that geography.
    const geography = env.BEDROCK_MODEL_ID.match(/^(us|eu)\./)?.[1];
    if (env.AI_PROVIDER === "bedrock" && geography && !env.AWS_REGION.startsWith(`${geography}-`)) {
      reject("BEDROCK_MODEL_ID", `a "${geography}." model can't be called from ${env.AWS_REGION}`);
    }
  })
  .transform((env) => ({
    ...env,
    PORTAL_SECRET: env.PORTAL_SECRET ?? (env.APP_ENV === "development" ? DEV_PORTAL_SECRET : undefined),
  }));
export type Env = z.infer<typeof EnvSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  // "KEY=" means "not set", so drop empty strings before defaults are applied.
  const values = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ""));
  // The default is for a laptop. A deployed server that says nothing must not count as one.
  if (values.NODE_ENV === "production" && !values.APP_ENV) {
    throw new Error("Invalid environment:\nAPP_ENV must be set for a production build");
  }
  const result = EnvSchema.safeParse(values);
  if (!result.success) throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  return result.data;
}

let cached: Env | undefined;

// Validated on first use, so a build needs no secrets. Start-up calls it once.
export const env = () => (cached ??= parseEnv(process.env));
