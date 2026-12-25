CREATE TYPE "public"."category" AS ENUM('gas', 'plumbing', 'heating', 'lock', 'electrical', 'appliance', 'other');--> statement-breakpoint
CREATE TYPE "public"."deadline_basis" AS ENUM('statute', 'policy');--> statement-breakpoint
CREATE TYPE "public"."deadline_kind" AS ENUM('respond', 'complete');--> statement-breakpoint
CREATE TYPE "public"."ticket_event_type" AS ENUM('opened', 'reported_again', 'severity_raised', 'closed');--> statement-breakpoint
CREATE TYPE "public"."jurisdiction" AS ENUM('US-CA', 'US-AL');--> statement-breakpoint
CREATE TYPE "public"."severity" AS ENUM('routine', 'urgent', 'emergency');--> statement-breakpoint
CREATE TYPE "public"."ticket_status" AS ENUM('open', 'resolved', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."emergency_trigger" AS ENUM('gas_smell', 'flooding', 'no_heat', 'door_not_locking');--> statement-breakpoint
CREATE TABLE "properties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"jurisdiction" "jurisdiction" NOT NULL,
	"time_zone" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"client_request_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"description" text NOT NULL,
	"safety" jsonb NOT NULL,
	"reported_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket_deadlines" (
	"ticket_id" uuid NOT NULL,
	"kind" "deadline_kind" NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"rule_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"basis" "deadline_basis" NOT NULL,
	"citation" text,
	"source_url" text,
	"verified" boolean NOT NULL,
	CONSTRAINT "ticket_deadlines_ticket_id_kind_pk" PRIMARY KEY("ticket_id","kind")
);
--> statement-breakpoint
CREATE TABLE "ticket_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"type" "ticket_event_type" NOT NULL,
	"detail" text,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"category" "category" NOT NULL,
	"severity" "severity" NOT NULL,
	"triggers" "emergency_trigger"[] NOT NULL,
	"status" "ticket_status" DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "tickets_closed_at_matches_status" CHECK (("tickets"."status" = 'open') = ("tickets"."closed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"property_id" uuid NOT NULL,
	"label" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_deadlines" ADD CONSTRAINT "ticket_deadlines_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reports_unit_client_request_uq" ON "reports" USING btree ("unit_id","client_request_id");--> statement-breakpoint
CREATE INDEX "reports_ticket_idx" ON "reports" USING btree ("ticket_id","reported_at");--> statement-breakpoint
CREATE INDEX "ticket_events_ticket_idx" ON "ticket_events" USING btree ("ticket_id","occurred_at");--> statement-breakpoint
CREATE INDEX "tickets_open_unit_category_idx" ON "tickets" USING btree ("unit_id","category") WHERE "tickets"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "units_property_label_uq" ON "units" USING btree ("property_id","label");