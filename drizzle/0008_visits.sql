CREATE TYPE "public"."visit_status" AS ENUM('held', 'booked');--> statement-breakpoint
ALTER TYPE "public"."ticket_event_type" ADD VALUE 'visit_booked';--> statement-breakpoint
ALTER TYPE "public"."ticket_event_type" ADD VALUE 'visit_cancelled';--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"jurisdiction" "jurisdiction" NOT NULL,
	"trades" "category"[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" "visit_status" DEFAULT 'held' NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visits_only_holds_expire" CHECK (("visits"."status" = 'held') = ("visits"."expires_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visits" ADD CONSTRAINT "visits_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "visits_vendor_window_uq" ON "visits" USING btree ("vendor_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "visits_one_booked_per_ticket_uq" ON "visits" USING btree ("ticket_id") WHERE "visits"."status" = 'booked';--> statement-breakpoint
CREATE INDEX "visits_ticket_idx" ON "visits" USING btree ("ticket_id");