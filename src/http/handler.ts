import "server-only";
import { randomUUID } from "node:crypto";
import { DrizzleQueryError } from "drizzle-orm";
import {
  AlreadyBookedError,
  CancelledError,
  ConversationClosedError,
  ForbiddenError,
  HoldExpiredError,
  NotFoundError,
  NotShareableError,
  OfferClosedError,
  PossibleDuplicateError,
  RequestIdReusedError,
  StorageUnavailableError,
  TicketClosedError,
  TurnRunningError,
  TurnSupersededError,
  WindowNotOfferedError,
  WindowTakenError,
} from "@/domain/errors";
import { Problem } from "./problem";

type Handler<Ctx> = (req: Request, ctx: Ctx, requestId: string) => Promise<Response>;
type Route<Ctx> = (req: Request, ctx: Ctx) => Promise<Response>;

// Gives every route the same request ids, error format and logging.
export function route<Ctx>(handler: Handler<Ctx>): Route<Ctx> {
  return async (req, ctx) => {
    const requestId = requestIdOf(req);
    try {
      const res = await handler(req, ctx, requestId);
      res.headers.set("x-request-id", requestId);
      return res;
    } catch (err) {
      const problem = problemFor(err, req, requestId);
      // 499 is a convention for "client closed the request". Nobody receives it.
      return problem ? problem.toResponse(req, requestId) : new Response(null, { status: 499 });
    }
  };
}

// Logs what went wrong and returns what the client may know; undefined if the client is gone.
export function problemFor(err: unknown, req: Request, requestId: string): Problem | undefined {
  const label = `[${requestId}] ${req.method} ${new URL(req.url).pathname}`;
  if (err instanceof CancelledError) {
    console.info(`${label} client left, model call cancelled`);
    return undefined;
  }
  if (err instanceof StorageUnavailableError) {
    console.warn(`${label} failed:`, err.message);
    return new Problem("storage_unavailable");
  }
  const problem = toProblem(err);
  if (problem) return problem;
  console.error(`${label} failed:`, describeForLog(err));
  return new Problem("internal_error");
}

function toProblem(err: unknown) {
  if (err instanceof Problem) return err;
  if (err instanceof NotFoundError) return new Problem("not_found", err.message);
  if (err instanceof ForbiddenError) return new Problem("forbidden", err.message);
  if (err instanceof NotShareableError) return new Problem("not_shareable", err.message);
  if (err instanceof TicketClosedError) return new Problem("ticket_closed", err.message);
  if (err instanceof ConversationClosedError) return new Problem("conversation_closed", err.message);
  if (err instanceof TurnRunningError) return new Problem("turn_running", err.message);
  if (err instanceof TurnSupersededError) return new Problem("turn_superseded", err.message);
  if (err instanceof WindowTakenError) return new Problem("window_taken", err.message);
  if (err instanceof WindowNotOfferedError) return new Problem("window_not_offered", err.message);
  if (err instanceof HoldExpiredError) return new Problem("hold_expired", err.message);
  if (err instanceof AlreadyBookedError) return new Problem("already_booked", err.message);
  if (err instanceof OfferClosedError) return new Problem("offer_closed", err.message);
  if (err instanceof RequestIdReusedError) return new Problem("request_id_reused", err.message);
  if (err instanceof PossibleDuplicateError) {
    return new Problem(
      "possible_duplicate",
      'send the report again with "sameAs" set to one of these ticket ids, or to "none"',
      { openTickets: err.openTickets.map(({ id, category, openedAt }) => ({ id, category, openedAt })) },
    );
  }
  return undefined;
}

// Accept a caller's id only if it cannot inject text into the logs.
function requestIdOf(req: Request) {
  const given = req.headers.get("x-request-id") ?? "";
  return /^[A-Za-z0-9._-]{1,64}$/.test(given) ? given : randomUUID();
}

// Identifiers only. Error messages can contain what a tenant wrote,
// because the database library puts query parameters in them.
export function describeForLog(err: unknown) {
  if (!(err instanceof Error)) return { name: typeof err };
  const source = (err.cause ?? err) as Record<string, unknown>;
  const text = (key: string) => (typeof source[key] === "string" ? source[key] : undefined);
  const messageStart = err.stack?.indexOf(err.message) ?? -1;
  return {
    name: err instanceof DrizzleQueryError ? "DrizzleQueryError" : err.name,
    code: text("code"),
    constraint: text("constraint"),
    table: text("table"),
    // Take frames only from after the message: a tenant can write a line starting with "at ".
    stack:
      messageStart < 0
        ? undefined
        : err.stack
            ?.slice(messageStart + err.message.length)
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("at "))
            .slice(0, 5),
  };
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

// Handlers for the methods a route does not support, with the Allow header HTTP requires.
export function onlyAllow(...methods: Method[]) {
  const listed = methods.flatMap((m) => (m === "GET" ? ["GET", "HEAD"] : [m]));
  const headers = { Allow: [...listed, "OPTIONS"].join(", ") };
  const reject = async (req: Request) =>
    new Problem("method_not_allowed", `${req.method} is not supported here`).toResponse(
      req,
      requestIdOf(req),
      headers,
    );
  const OPTIONS = async () => new Response(null, { status: 204, headers });
  return { GET: reject, POST: reject, PUT: reject, PATCH: reject, DELETE: reject, OPTIONS };
}
