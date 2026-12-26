import { tool } from "ai";
import * as z from "zod";
import type { Room } from "@/domain/rooms";
import { CATEGORIES, type Category } from "@/domain/types";

// An open ticket, or one that was resolved a short time ago. It never holds what somebody wrote.
export type RelatedTicket = {
  id: string;
  status: "open" | "resolved";
  rooms: Room[];
  openedAt: Date;
  closedAt: Date | null;
};

// `null` means that the search failed. The search belongs to one home; the model cannot name another.
export type FindTickets = (category: Category) => Promise<RelatedTicket[] | null>;

export const FIND_TICKETS = {
  description:
    "Find open and recently resolved repair tickets of this home for one trade. Use it once the trade is clear, before you answer with a draft.",
  inputSchema: z.object({
    category: z.enum(CATEGORIES).describe("The trade that is needed"),
  }),
};

const DAY = 24 * 60 * 60 * 1000;

// The tools for one request, and the tickets that the model has really seen in it.
export function intakeTools(findTickets: FindTickets, now: Date) {
  const seen = new Map<string, RelatedTicket>();
  const daysSince = (date: Date) => Math.floor((now.getTime() - date.getTime()) / DAY);

  const tools = {
    findTickets: tool({
      ...FIND_TICKETS,
      execute: async ({ category }) => {
        const found = await findTickets(category);
        // An answer, not an error: the model can go on without this.
        if (!found) return { available: false as const };
        return {
          available: true as const,
          tickets: found.map((ticket) => {
            // A short name is easier to repeat correctly than a real id, and an invented one is noticed.
            const ref = `T${seen.size + 1}`;
            seen.set(ref, ticket);
            return {
              ref,
              status: ticket.status,
              rooms: ticket.rooms,
              openedDaysAgo: daysSince(ticket.openedAt),
              resolvedDaysAgo: ticket.closedAt && daysSince(ticket.closedAt),
            };
          }),
        };
      },
    }),
  };
  return { tools, ticketFor: (ref: string | null) => (ref && seen.get(ref)) || null };
}
