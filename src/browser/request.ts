import * as z from "zod";

// Requests from the page to this server. They never throw: a failure is a value.

export type Fetch = typeof fetch;

export const UNAVAILABLE = "The service cannot be reached right now.";

// The page stays open, so nothing that was written is lost.
export const SIGNED_OUT = "You are signed out. Please sign in again in a new window, then come back here and try again.";

export const send = (method: "POST" | "PUT", body: unknown, signal: AbortSignal): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
  signal,
});
export const post = (body: unknown, signal: AbortSignal) => send("POST", body, signal);

const openTicket = z.object({ id: z.string(), openedAt: z.string() });
export type OpenTicket = z.infer<typeof openTicket>;

const ProblemBody = z.object({
  type: z.string().transform((type) => type.split(":").at(-1) ?? ""),
  openTickets: z.array(openTicket).optional(),
});

export type Failure = { status: number; code: string; openTickets?: OpenTicket[] };
export type Result<T> = { ok: true; data: T } | ({ ok: false } & Failure);
export const NO_ANSWER: Failure = { status: 0, code: "" };
export const isSignedOut = ({ status }: Failure) => status === 401;

export async function call<S extends z.ZodType>(
  fetchImpl: Fetch, url: string, init: RequestInit, schema: S,
): Promise<Result<z.infer<S>>> {
  try {
    const res = await fetchImpl(url, init);
    if (!res.ok) return { ok: false, ...(await failureOf(res)) };
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, ...NO_ANSWER };
  } catch {
    return { ok: false, ...NO_ANSWER };
  }
}

export async function failureOf(res: Response): Promise<Failure> {
  const parsed = ProblemBody.safeParse(await res.json().catch(() => null));
  const { type: code, openTickets } = parsed.success ? parsed.data : { type: "", openTickets: undefined };
  return { status: res.status, code, openTickets };
}
