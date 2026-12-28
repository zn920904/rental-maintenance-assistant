import {
  APICallError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  RetryError,
  StreamProviderError,
} from "ai";

export type AiFailureReason =
  | "no_credentials"
  | "access_denied"
  | "no_credit"
  | "throttled"
  | "bad_request"
  | "timeout"
  | "upstream_error"
  | "invalid_output";

type Details = { name: string; status?: number; apiError?: string };

// A failed model call. It holds identifiers only, never what a tenant wrote.
export class AiCallError extends Error {
  constructor(
    readonly reason: AiFailureReason,
    private readonly details: Details,
  ) {
    super(`model call failed: ${reason}`);
  }

  toLog() {
    return { reason: this.reason, ...this.details };
  }
}

// Sorts everything the AI SDK can throw into one of the reasons above.
// Unknown errors come back unchanged, so a bug in this code still becomes a 500.
export function toAiCallError(err: unknown): unknown {
  if (err instanceof AiCallError) return err;
  if (RetryError.isInstance(err)) return toAiCallError(err.lastError);

  // The answer does not fit the schema, or the steps ran out before there was one.
  // These errors carry the raw model output, which often repeats the tenant's words.
  if (NoObjectGeneratedError.isInstance(err) || NoOutputGeneratedError.isInstance(err)) {
    return new AiCallError("invalid_output", { name: err.name });
  }
  if (APICallError.isInstance(err)) {
    const status = err.statusCode;
    const apiError = err.responseHeaders?.["x-amzn-errortype"]?.split(":")[0] ?? anthropicError(err.data);
    // Anthropic answers this with 400, like a request that is wrong.
    const reason = status === 402 || /credit balance/i.test(err.message) ? "no_credit" : reasonFor(status);
    return new AiCallError(reason, { name: "APICallError", status, apiError });
  }
  // Both services can also fail after they have started to answer.
  if (StreamProviderError.isInstance(err)) {
    const { statusCode: status, type: apiError } = err;
    return new AiCallError(reasonFor(status), { name: "StreamProviderError", status, apiError });
  }
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return new AiCallError("timeout", { name: err.name });
    }
    // Credentials that expire during a call arrive as a plain Error.
    if (err.message.startsWith("AWS credential provider failed")) {
      return new AiCallError("no_credentials", { name: err.name });
    }
  }
  return err;
}

// The type only. The message can quote the request.
const anthropicError = (data: unknown) => (data as { error?: { type?: string } } | undefined)?.error?.type;

function reasonFor(status: number | undefined): AiFailureReason {
  // 404: this account has no model of that name.
  if (status === 401 || status === 403 || status === 404) return "access_denied";
  if (status === 408) return "timeout";
  if (status === 429) return "throttled";
  // Bedrock answers 424 when the model itself fails.
  if (status !== undefined && status >= 400 && status < 500 && status !== 424) return "bad_request";
  return "upstream_error";
}
