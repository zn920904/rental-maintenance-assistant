// Failures in the language of the business. HTTP status codes are chosen in src/http.

export class NotFoundError extends Error {
  constructor(readonly resource: "unit" | "ticket") {
    super(`${resource} not found`);
  }
}

export class RequestIdReusedError extends Error {
  constructor() {
    super("clientRequestId was already used for a different report");
  }
}

export class TicketClosedError extends Error {
  constructor(readonly status: string) {
    super(`ticket is already ${status}`);
  }
}

export type OpenTicketSummary = { id: string; category: string; openedAt: Date };

// The tenant must say whether this is the same problem. Nothing has been stored.
export class PossibleDuplicateError extends Error {
  constructor(readonly openTickets: OpenTicketSummary[]) {
    super("an open ticket for the same unit and category exists");
  }
}

// Nobody waits for the answer any more. This is not a failure and must not raise an alarm.
export class CancelledError extends Error {
  constructor() {
    super("cancelled by the client");
  }
}
