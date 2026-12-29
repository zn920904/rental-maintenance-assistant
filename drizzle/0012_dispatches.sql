CREATE TYPE "public"."dispatch_outcome" AS ENUM('accepted', 'nobody', 'stopped', 'failed');--> statement-breakpoint
CREATE TYPE "public"."dispatch_step" AS ENUM('summarize', 'offer', 'wait');--> statement-breakpoint
CREATE TYPE "public"."offer_answer" AS ENUM('accepted', 'declined', 'expired', 'withdrawn');--> statement-breakpoint
ALTER TYPE "public"."ticket_event_type" ADD VALUE 'vendor_accepted';--> statement-breakpoint
ALTER TYPE "public"."ticket_event_type" ADD VALUE 'vendor_not_found';--> statement-breakpoint
CREATE TABLE "dispatch_log" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "dispatch_log_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"dispatch_id" uuid NOT NULL,
	"what" text NOT NULL,
	"detail" text,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dispatch_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"answer" "offer_answer",
	"answered_at" timestamp with time zone,
	"answered_by" text,
	CONSTRAINT "dispatch_offers_answered" CHECK (("dispatch_offers"."answer" is null) = ("dispatch_offers"."answered_at" is null))
);
--> statement-breakpoint
CREATE TABLE "dispatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"started_by" text,
	"step" "dispatch_step" DEFAULT 'summarize' NOT NULL,
	"outcome" "dispatch_outcome",
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"summary" jsonb,
	"vendor_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "dispatches_ended" CHECK (("dispatches"."outcome" is null) = ("dispatches"."ended_at" is null)),
	CONSTRAINT "dispatches_vendor" CHECK (("dispatches"."outcome" is not distinct from 'accepted') = ("dispatches"."vendor_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "dispatch_log" ADD CONSTRAINT "dispatch_log_dispatch_id_dispatches_id_fk" FOREIGN KEY ("dispatch_id") REFERENCES "public"."dispatches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_dispatch_id_dispatches_id_fk" FOREIGN KEY ("dispatch_id") REFERENCES "public"."dispatches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dispatch_log_dispatch_idx" ON "dispatch_log" USING btree ("dispatch_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_offers_vendor_uq" ON "dispatch_offers" USING btree ("dispatch_id","vendor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_offers_one_open_uq" ON "dispatch_offers" USING btree ("dispatch_id") WHERE "dispatch_offers"."answer" is null;--> statement-breakpoint
CREATE INDEX "dispatch_offers_open_idx" ON "dispatch_offers" USING btree ("vendor_id") WHERE "dispatch_offers"."answer" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "dispatches_request_uq" ON "dispatches" USING btree ("ticket_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatches_one_live_uq" ON "dispatches" USING btree ("ticket_id") WHERE "dispatches"."outcome" is null or "dispatches"."outcome" = 'accepted';--> statement-breakpoint
CREATE INDEX "dispatches_ready_idx" ON "dispatches" USING btree ("run_at") WHERE "dispatches"."outcome" is null;