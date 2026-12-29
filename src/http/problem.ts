// One error shape for the whole API: RFC 9457 problem details.

const PROBLEMS = {
  malformed_body: [400, "Request body could not be read"],
  sign_in_required: [401, "Not signed in"],
  client_unknown: [401, "Credentials missing or wrong"],
  link_refused: [403, "This link does not allow the request"],
  forbidden: [403, "Not allowed"],
  not_found: [404, "Resource not found"],
  method_not_allowed: [405, "Method not allowed"],
  possible_duplicate: [409, "This problem may already be reported"],
  ticket_closed: [409, "Ticket is already closed"],
  conversation_closed: [409, "Conversation is closed"],
  not_shareable: [409, "Conversation cannot be shared"],
  turn_running: [409, "Another message is being answered"],
  turn_superseded: [409, "A newer message was sent"],
  window_taken: [409, "That time is taken"],
  window_not_offered: [409, "That time is not on offer"],
  hold_expired: [409, "The time is not held any more"],
  already_booked: [409, "The visit is already booked"],
  offer_closed: [409, "The offer has ended"],
  upload_missing: [409, "The photo was not uploaded"],
  photo_limit: [409, "Too many photos in this conversation"],
  already_uploaded: [412, "This link was already used"],
  body_too_large: [413, "Request body is too large"],
  unsupported_media_type: [415, "Unsupported media type"],
  image_type_mismatch: [415, "Image type does not match its content"],
  validation_failed: [422, "Request is not valid"],
  image_unreadable: [422, "Image could not be read"],
  upload_mismatch: [422, "Upload is not what was announced"],
  image_has_extra_data: [422, "Image contains more than a picture"],
  request_id_reused: [422, "Request id was reused"],
  internal_error: [500, "Something went wrong"],
  photo_not_read: [503, "Photo could not be read at the moment"],
  storage_unavailable: [503, "Photos cannot be stored at the moment"],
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
