import { relations, sql } from "drizzle-orm";
import {
  bigint,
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
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { IntakeResult } from "@/ai/intake";
import type { BriefOutput, PhotoOutput } from "@/ai/output";
import type { ConversationAction } from "@/auth/policy";
import type { ImageType } from "@/domain/image";
import { DISPATCH_OUTCOMES, DISPATCH_STEPS, OFFER_ANSWERS } from "@/domain/dispatch";
import { MAIL_KINDS, MAIL_STATUSES } from "@/domain/mail";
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
export const conversationStatus = pgEnum("conversation_status", ["open", "reported"]);
export const photoStatus = pgEnum("photo_status", ["pending", "stored"]);
export const visitStatus = pgEnum("visit_status", ["held", "booked"]);
export const messageRole = pgEnum("message_role", ["tenant", "assistant"]);
export const eventType = pgEnum("ticket_event_type", [
  "opened",
  "reported_again",
  "severity_raised",
  "closed",
  "visit_booked",
  "visit_cancelled",
  "vendor_accepted",
  "vendor_not_found",
]);
export const dispatchStep = pgEnum("dispatch_step", DISPATCH_STEPS);
export const dispatchOutcome = pgEnum("dispatch_outcome", DISPATCH_OUTCOMES);
export const offerAnswer = pgEnum("offer_answer", OFFER_ANSWERS);
export const mailKind = pgEnum("mail_kind", MAIL_KINDS);
export const mailStatus = pgEnum("mail_status", MAIL_STATUSES);

const id = () => uuid("id").primaryKey().defaultRandom();
const instant = (name: string) => timestamp(name, { withTimezone: true });

export const properties = pgTable("properties", {
  id: id(),
  name: text("name").notNull(),
  jurisdiction: jurisdiction("jurisdiction").notNull(),
  timeZone: text("time_zone").notNull(),
  // The property office, which has to act when no company is found
  email: text("email"),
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

// What the company installed in a unit. Labels read from photos are compared with this.
export const appliances = pgTable(
  "appliances",
  {
    id: id(),
    unitId: uuid("unit_id")
      .notNull()
      .references(() => units.id),
    name: text("name").notNull(),
    brand: text("brand").notNull(),
    model: text("model").notNull(),
    serial: text("serial").notNull(),
  },
  (table) => [uniqueIndex("appliances_unit_serial_uq").on(table.unitId, table.serial)],
);

// Which homes, properties and companies belong to a person. The person is only an id here:
// "tenants:" or "staff:" and the subject at that identity provider.
export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    userId: text("user_id").notNull(),
    unitId: uuid("unit_id").references(() => units.id, { onDelete: "cascade" }),
    propertyId: uuid("property_id").references(() => properties.id, { onDelete: "cascade" }),
    vendorId: uuid("vendor_id").references((): AnyPgColumn => vendors.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("memberships_unit_uq").on(table.userId, table.unitId),
    uniqueIndex("memberships_property_uq").on(table.userId, table.propertyId),
    uniqueIndex("memberships_vendor_uq").on(table.userId, table.vendorId),
    check("memberships_one_thing", sql`num_nonnulls(${table.unitId}, ${table.propertyId}, ${table.vendorId}) = 1`),
  ],
);

// Links from the resident portal. Only the hash of a token is kept, and only a short name.
export const handoffs = pgTable("handoffs", {
  tokenHash: text("token_hash").primaryKey(),
  subject: text("subject").notNull(),
  name: text("name").notNull(),
  unitId: uuid("unit_id").references(() => units.id, { onDelete: "cascade" }),
  expiresAt: instant("expires_at").notNull(),
  spentAt: instant("spent_at"),
});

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

// A tenant describes one problem to the assistant.
export const conversations = pgTable("conversations", {
  id: id(),
  unitId: uuid("unit_id")
    .notNull()
    .references(() => units.id),
  // Empty for conversations from before there was a sign-in. Nobody can open those.
  userId: text("user_id"),
  safety: jsonb("safety").$type<SafetyAnswers>().notNull(),
  status: conversationStatus("status").notNull().default("open"),
  // Which request may answer now, and until when
  leaseId: uuid("lease_id"),
  leaseUntil: instant("lease_until"),
  createdAt: instant("created_at").notNull().defaultNow(),
});

// The author lets the managers of the property read a conversation until a certain time.
export const conversationShares = pgTable("conversation_shares", {
  conversationId: uuid("conversation_id")
    .primaryKey()
    .references(() => conversations.id, { onDelete: "cascade" }),
  expiresAt: instant("expires_at").notNull(),
});

// Who read a conversation of somebody else, and until when that was allowed. Append-only, and
// without a foreign key, so it outlives the conversation.
export const accessLog = pgTable(
  "access_log",
  {
    id: id(),
    userId: text("user_id").notNull(),
    action: text("action").$type<ConversationAction>().notNull(),
    conversationId: uuid("conversation_id").notNull(),
    sharedUntil: instant("shared_until").notNull(),
    occurredAt: instant("occurred_at").notNull().defaultNow(),
  },
  (table) => [index("access_log_conversation_idx").on(table.conversationId, table.occurredAt)],
);

// What the tenant wrote and what the tenant saw, not what the model exchanged with its tools.
export const conversationMessages = pgTable(
  "conversation_messages",
  {
    id: id(),
    seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRole("role").notNull(),
    text: text("text").notNull(),
    // Tenant messages only
    clientMessageId: uuid("client_message_id"),
    // Answers only
    replyTo: uuid("reply_to").references((): AnyPgColumn => conversationMessages.id, { onDelete: "cascade" }),
    turn: jsonb("turn").$type<IntakeResult["turn"]>(),
    decidedBy: text("decided_by").$type<IntakeResult["decidedBy"]>(),
    modelId: text("model_id"),
    promptVersion: text("prompt_version"),
    createdAt: instant("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("conversation_messages_order_idx").on(table.conversationId, table.seq),
    uniqueIndex("conversation_messages_client_uq").on(table.conversationId, table.clientMessageId),
    // One answer per message, so a retry cannot store a second one.
    uniqueIndex("conversation_messages_reply_uq").on(table.replyTo),
    check(
      "conversation_messages_shape",
      sql`case when ${table.role} = 'tenant'
        then ${table.clientMessageId} is not null and ${table.replyTo} is null and ${table.turn} is null
        else ${table.clientMessageId} is null and ${table.replyTo} is not null and ${table.turn} is not null
          and ${table.decidedBy} is not null
        end`,
    ),
  ],
);

// A photo from a tenant. The file is in the photo storage, and this row says what it is.
export const photos = pgTable(
  "photos",
  {
    id: id(),
    // No cascade: the file has to be deleted too.
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id),
    // Set when the tenant sends the photo with a report
    reportId: uuid("report_id").references(() => reports.id),
    storageKey: text("storage_key").notNull().unique(),
    type: text("type").$type<ImageType>().notNull(),
    bytes: integer("bytes").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    status: photoStatus("status").notNull().default("pending"),
    // Of the bytes that were checked
    sha256: text("sha256"),
    createdAt: instant("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("photos_conversation_idx").on(table.conversationId),
    index("photos_report_idx").on(table.reportId),
    check("photos_checked", sql`(${table.status} = 'stored') = (${table.sha256} is not null)`),
  ],
);

// What the model saw in a photo, so the same photo is paid for once.
export const photoReadings = pgTable(
  "photo_readings",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    imageHash: text("image_hash").notNull(),
    promptVersion: text("prompt_version").notNull(),
    modelId: text("model_id").notNull(),
    content: jsonb("content").$type<PhotoOutput>().notNull(),
    createdAt: instant("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.imageHash, table.promptVersion, table.modelId] }),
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
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    // Who sent it. Empty for reports from before there was a sign-in.
    userId: text("user_id"),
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
    index("reports_conversation_idx").on(table.conversationId),
  ],
);

// A company that does repairs. It works in one state, because licences end at the border.
export const vendors = pgTable("vendors", {
  id: id(),
  name: text("name").notNull(),
  jurisdiction: jurisdiction("jurisdiction").notNull(),
  trades: category("trades").array().notNull(),
  // Where new jobs are announced
  email: text("email"),
});

// A window of a vendor's time, first held for a few minutes and then booked. A free one has no row.
export const visits = pgTable(
  "visits",
  {
    id: id(),
    vendorId: uuid("vendor_id")
      .notNull()
      .references(() => vendors.id),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    startsAt: instant("starts_at").notNull(),
    endsAt: instant("ends_at").notNull(),
    status: visitStatus("status").notNull().default("held"),
    expiresAt: instant("expires_at"),
    createdAt: instant("created_at").notNull().defaultNow(),
  },
  (table) => [
    // A vendor cannot be promised to two homes at the same time.
    uniqueIndex("visits_vendor_window_uq").on(table.vendorId, table.startsAt),
    uniqueIndex("visits_one_booked_per_ticket_uq").on(table.ticketId).where(sql`${table.status} = 'booked'`),
    index("visits_ticket_idx").on(table.ticketId),
    check("visits_only_holds_expire", sql`(${table.status} = 'held') = (${table.expiresAt} is not null)`),
  ],
);

// The search for a company that takes a job. The worker takes the runs whose time has come. A lease
// says who works on one, so a worker that died is replaced and one that was only slow writes nothing.
export const dispatches = pgTable(
  "dispatches",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    // Names the click, so a click that is sent again is the same run.
    requestId: uuid("request_id").notNull(),
    // Empty if an emergency started it
    startedBy: text("started_by"),
    step: dispatchStep("step").notNull().default("summarize"),
    outcome: dispatchOutcome("outcome"),
    // When there is something to do
    runAt: instant("run_at").notNull().defaultNow(),
    // How often this step was taken
    attempts: integer("attempts").notNull().default(0),
    leaseId: uuid("lease_id"),
    leaseUntil: instant("lease_until"),
    // Without phone numbers and codes, because companies that decline read it too
    summary: jsonb("summary").$type<BriefOutput>(),
    vendorId: uuid("vendor_id").references(() => vendors.id),
    startedAt: instant("started_at").notNull().defaultNow(),
    endedAt: instant("ended_at"),
  },
  (table) => [
    uniqueIndex("dispatches_request_uq").on(table.ticketId, table.requestId),
    // Two companies must not both believe that the job is theirs.
    uniqueIndex("dispatches_one_live_uq").on(table.ticketId).where(sql`${table.outcome} is null or ${table.outcome} = 'accepted'`),
    index("dispatches_ready_idx").on(table.runAt).where(sql`${table.outcome} is null`),
    check("dispatches_ended", sql`(${table.outcome} is null) = (${table.endedAt} is null)`),
    check("dispatches_vendor", sql`(${table.outcome} is not distinct from 'accepted') = (${table.vendorId} is not null)`),
  ],
);

// One company is asked at a time, and each of them once per run.
export const dispatchOffers = pgTable(
  "dispatch_offers",
  {
    id: id(),
    dispatchId: uuid("dispatch_id")
      .notNull()
      .references(() => dispatches.id, { onDelete: "cascade" }),
    vendorId: uuid("vendor_id")
      .notNull()
      .references(() => vendors.id),
    offeredAt: instant("offered_at").notNull().defaultNow(),
    expiresAt: instant("expires_at").notNull(),
    answer: offerAnswer("answer"),
    answeredAt: instant("answered_at"),
    // Empty if time or a closed ticket answered
    answeredBy: text("answered_by"),
  },
  (table) => [
    uniqueIndex("dispatch_offers_vendor_uq").on(table.dispatchId, table.vendorId),
    uniqueIndex("dispatch_offers_one_open_uq").on(table.dispatchId).where(sql`${table.answer} is null`),
    index("dispatch_offers_open_idx").on(table.vendorId).where(sql`${table.answer} is null`),
    check("dispatch_offers_answered", sql`(${table.answer} is null) = (${table.answeredAt} is null)`),
  ],
);

// Every step of a run, append-only. It answers "why did nobody come?".
export const dispatchLog = pgTable(
  "dispatch_log",
  {
    seq: bigint("seq", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    dispatchId: uuid("dispatch_id")
      .notNull()
      .references(() => dispatches.id, { onDelete: "cascade" }),
    what: text("what").notNull(),
    detail: text("detail"),
    occurredAt: instant("occurred_at").notNull().default(sql`clock_timestamp()`),
  },
  (table) => [index("dispatch_log_dispatch_idx").on(table.dispatchId, table.seq)],
);

// Mail that has to go out. A row is written together with what it reports.
export const mails = pgTable(
  "mails",
  {
    id: id(),
    kind: mailKind("kind").notNull(),
    key: text("key").notNull().unique(),
    dispatchId: uuid("dispatch_id")
      .notNull()
      .references(() => dispatches.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id").references(() => dispatchOffers.id, { onDelete: "cascade" }),
    status: mailStatus("status").notNull().default("waiting"),
    runAt: instant("run_at").notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    leaseId: uuid("lease_id"),
    leaseUntil: instant("lease_until"),
    lastError: text("last_error"),
    createdAt: instant("created_at").notNull().defaultNow(),
    finishedAt: instant("finished_at"),
  },
  (table) => [
    index("mails_ready_idx").on(table.runAt).where(sql`${table.status} = 'waiting'`),
    check("mails_offer", sql`(${table.kind} = 'offer') = (${table.offerId} is not null)`),
    check("mails_finished", sql`(${table.status} = 'waiting') = (${table.finishedAt} is null)`),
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
