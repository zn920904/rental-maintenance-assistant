CREATE TYPE "public"."brief_audience" AS ENUM('manager', 'vendor');--> statement-breakpoint
CREATE TABLE "ticket_briefs" (
	"key" text PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"audience" "brief_audience" NOT NULL,
	"prompt_version" text NOT NULL,
	"model_id" text NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ticket_briefs" ADD CONSTRAINT "ticket_briefs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_briefs_ticket_idx" ON "ticket_briefs" USING btree ("ticket_id");