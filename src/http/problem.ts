// One error shape for the whole API: RFC 9457 problem details.

const PROBLEMS = {
  malformed_body: [400, "Request body could not be read"],
  sign_in_required: [403, "Staff account required"],
  not_found: [404, "Resource not found"],
  method_not_allowed: [405, "Method not allowed"],
  possible_duplicate: [409, "This problem may already be reported"],
  ticket_closed: [409, "Ticket is already closed"],
  conversation_closed: [409, "Conversation is closed"],
  turn_running: [409, "Another message is being answered"],
  turn_superseded: [409, "A newer message was sent"],
  photo_limit: [409, "Too many photos in this conversation"],
  body_too_large: [413, "Request body is too large"],
  unsupported_media_type: [415, "Unsupported media type"],
  image_type_mismatch: [415, "Image type does not match its content"],
  validation_failed: [422, "Request is not valid"],
  image_unreadable: [422, "Image could not be read"],
  image_too_large: [422, "Image has too many pixels"],
  request_id_reused: [422, "Request id was reused"],
  internal_error: [500, "Something went wrong"],
  photo_not_read: [503, "Photo could not be read at the moment"],
} as const satisfies Record<string, readonly [number, string]>;

export type ProblemCode = keyof typeof PROBLEMS;

export class Problem extends Error {
  constructor(
    readonly code: ProblemCode,
    readonly detail?: string,
    // Extra members, for example the invalid fields
    readonly extra: Record<string, unknown> = {},
  ) {
    super(detail ?? code);
  }

  toBody(req: Request, requestId: string) {
    const [status, title] = PROBLEMS[this.code];
    return {
      ...this.extra,
      type: `urn:rental-maintenance:problem:${this.code}`,
      title,
      status,
      detail: this.detail,
      instance: new URL(req.url).pathname,
      requestId,
    };
  }

  toResponse(req: Request, requestId: string, headers: Record<string, string> = {}) {
    const body = this.toBody(req, requestId);
    return Response.json(body, {
      status: body.status,
      headers: { ...headers, "Content-Type": "application/problem+json", "x-request-id": requestId },
    });
  }
}
