// Who may do what, as one table. How somebody is tied to a thing is looked up in src/db/access.ts,
// never taken from the request.

const TICKET_ACTIONS = ["ticket:read", "ticket:photos", "ticket:brief", "ticket:close", "ticket:dispatch", "visit:read", "visit:book"] as const;
const CONVERSATION_ACTIONS = ["conversation:read", "conversation:write", "conversation:share"] as const;
export type TicketAction = (typeof TICKET_ACTIONS)[number];
export type ConversationAction = (typeof CONVERSATION_ACTIONS)[number];
export type Action = TicketAction | ConversationAction;

const ALLOWED = {
  // of a ticket
  household: ["ticket:read", "visit:read", "visit:book"],
  manager: TICKET_ACTIONS,
  vendor: ["ticket:photos", "ticket:brief"],
  // of a conversation
  author: CONVERSATION_ACTIONS,
  reader: ["conversation:read"], // a manager whom the author lets read it for a while
} as const satisfies Record<string, readonly Action[]>;

export type Tie = keyof typeof ALLOWED;

// hidden: answered with 404, because "forbidden" would confirm that the thing exists.
// forbidden: answered with 403. Whoever is tied to a thing knows it, and "not found" would be a lie.
export function decide(tie: Tie | null, action: Action): "allow" | "forbidden" | "hidden" {
  if (!tie) return "hidden";
  const allowed: readonly Action[] = ALLOWED[tie];
  return allowed.includes(action) ? "allow" : "forbidden";
}
