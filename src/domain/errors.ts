// Failures in the language of the business. HTTP status codes are chosen in src/http.

export class NotFoundError extends Error {
  constructor(readonly resource: "unit" | "ticket" | "conversation" | "photo" | "visit" | "dispatch" | "offer") {
    super(`${resource} not found`);
  }
}

// Only for somebody who may know that the thing exists
export class ForbiddenError extends Error {
  constructor(thing: "ticket" | "conversation") {
    super(`you can see something of this ${thing}, but not do this with it`);
  }
}

export class RequestIdReusedError extends Error {
  constructor() {
    super("this id was already used for different content");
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

export class ConversationClosedError extends Error {
  constructor() {
    super("the report was sent; start a new conversation for another problem");
  }
}

export class TurnRunningError extends Error {
  constructor() {
    super("wait for the current answer, then send the same message again");
  }
}

// The answer came too late: a newer message, or an emergency, went first.
export class TurnSupersededError extends Error {
  constructor() {
    super("a newer message was sent; load the conversation again");
  }
}

export class StorageUnavailableError extends Error {
  constructor(reason: string) {
    super(`photo storage: ${reason}`);
  }
}

export class WindowTakenError extends Error {
  constructor() {
    super("nobody is free at that time any more; choose another one");
  }
}

export class WindowNotOfferedError extends Error {
  constructor() {
    super("that time is not on offer; load the times again");
  }
}

export class HoldExpiredError extends Error {
  constructor() {
    super("the time is not held any more; choose it again");
  }
}

export class AlreadyBookedError extends Error {
  constructor() {
    super("this ticket already has a visit");
  }
}

export class OfferClosedError extends Error {
  constructor() {
    super("this job is not on offer to you any more");
  }
}

export class NotShareableError extends Error {
  constructor() {
    super("a conversation can be shared after its report was sent, and while the ticket is open");
  }
}
