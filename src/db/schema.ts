import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { BriefOutput } from "@/ai/output";
import { ROOMS } from "@/domain/rooms";
import type { SafetyAnswers } from "@/domain/triage";
import * as t from "@/domain/types";

export const jurisdiction = pgEnum("jurisdiction", t.JURISDICTIONS);
export const category = pgEnum("category", t.CATEGORIES);
export const severity = pgEnum("severity", t.SEVERITIES);
export const trigger = pgEnum("emergency_trigger", t.TRIGGERS);
export const deadlineKind = pgEnum("deadline_kind", t.DEADLINE_KINDS);
export const deadlineBasis = pgEnum("deadline_basis", t.DEADLINE_BASES);
export const room = pgEnum("room", ROOMS);
export const briefAudience = pgEnum("brief_audience", t.BRIEF_AUDIENCES);
export const ticketStatus = pgEnum("ticket_status", ["open", "resolved", "cancelled"]);
export const eventType = pgEnum("ticket_event_type", [
  "opened",
  "reported_again",
  "severity_raised",
  "closed",
]);

const id = () => uuid("id").primaryKey().defaultRandom();
const instant = (name: string) => timestamp(name, { withTimezone: true });

export const properties = pgTable("properties", {
  id: id(),
  name: text("name").notNull(),
  jurisdiction: jurisdiction("jurisdiction").notNull(),
  timeZone: text("time_zone").notNull(),
});

export const units = pgTable(
  "units",
  {
    id: id(),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => properties.id),
    label: text("label").notNull(),
  },
  (table) => [uniqueIndex("units_property_label_uq").on(table.propertyId, table.label)],
);

// One problem that needs one repair.
export const tickets = pgTable(
  "tickets",
  {
    id: id(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => units.id),
    category: category("category").notNull(),
    severity: severity("severity").notNull(),
    triggers: trigger("triggers").array().notNull(),
    status: ticketStatus("status").notNull().default("open"),
    openedAt: instant("opened_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
    closedAt: instant("closed_at"),
  },
  (table) => [
    // Serves the search for a possible duplicate and for recent repairs.
    index("tickets_unit_category_idx").on(table.unitId, table.category),
    check("tickets_closed_at_matches_status", sql`(${table.status} = 'open') = (${table.closedAt} is null)`),
  ],
);

// One message from a tenant. Several reports can describe the same ticket.
export const reports = pgTable(
  "reports",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => units.id),
    clientRequestId: uuid("client_request_id").notNull(),
    // Hash of the request, to tell a retry from a reused id.
    fingerprint: text("fingerprint").notNull(),
    description: text("description").notNull(),
    room: room("room"),
    safety: jsonb("safety").$type<SafetyAnswers>().notNull(),
    reportedAt: instant("reported_at").notNull(),
  },
  (table) => [
    uniqueIndex("reports_unit_client_request_uq").on(table.unitId, table.clientRequestId),
    index("reports_ticket_idx").on(table.ticketId, table.reportedAt),
  ],
);

// A copy of the rule that was in force, so later rule changes do not rewrite history.
export const ticketDeadlines = pgTable(
  "ticket_deadlines",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    kind: deadlineKind("kind").notNull(),
    dueAt: instant("due_at").notNull(),
    ruleId: text("rule_id").notNull(),
    ruleVersion: integer("rule_version").notNull(),
    basis: deadlineBasis("basis").notNull(),
    citation: text("citation"),
    sourceUrl: text("source_url"),
    verified: boolean("verified").notNull(),
  },
  (table) => [primaryKey({ columns: [table.ticketId, table.kind] })],
);

// Append-only history of a ticket.
export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    type: eventType("type").notNull(),
    detail: text("detail"),
    occurredAt: instant("occurred_at").notNull(),
  },
  (table) => [index("ticket_events_ticket_idx").on(table.ticketId, table.occurredAt)],
);

// Summaries written by the model. The key is a hash of everything the model was given.
export const ticketBriefs = pgTable(
  "ticket_briefs",
  {
    key: text("key").primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    audience: briefAudience("audience").notNull(),
    promptVersion: text("prompt_version").notNull(),
    modelId: text("model_id").notNull(),
    content: jsonb("content").$type<BriefOutput>().notNull(),
    createdAt: instant("created_at").notNull().defaultNow(),
  },
  (table) => [index("ticket_briefs_ticket_idx").on(table.ticketId)],
);

export const ticketsRelations = relations(tickets, ({ many }) => ({
  reports: many(reports),
  deadlines: many(ticketDeadlines),
  events: many(ticketEvents),
}));
export const reportsRelations = relations(reports, ({ one }) => ({
  ticket: one(tickets, { fields: [reports.ticketId], references: [tickets.id] }),
}));
export const deadlinesRelations = relations(ticketDeadlines, ({ one }) => ({
  ticket: one(tickets, { fields: [ticketDeadlines.ticketId], references: [tickets.id] }),
}));
export const eventsRelations = relations(ticketEvents, ({ one }) => ({
  ticket: one(tickets, { fields: [ticketEvents.ticketId], references: [tickets.id] }),
}));
