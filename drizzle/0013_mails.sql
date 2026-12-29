CREATE TYPE "public"."mail_kind" AS ENUM('offer', 'no_company');--> statement-breakpoint
CREATE TYPE "public"."mail_status" AS ENUM('waiting', 'sent', 'dropped', 'dead');--> statement-breakpoint
CREATE TABLE "mails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "mail_kind" NOT NULL,
	"key" text NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"offer_id" uuid,
	"status" "mail_status" DEFAULT 'waiting' NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "mails_key_unique" UNIQUE("key"),
	CONSTRAINT "mails_offer" CHECK (("mails"."kind" = 'offer') = ("mails"."offer_id" is not null)),
	CONSTRAINT "mails_finished" CHECK (("mails"."status" = 'waiting') = ("mails"."finished_at" is null))
);
--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "vendors" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "mails" ADD CONSTRAINT "mails_dispatch_id_dispatches_id_fk" FOREIGN KEY ("dispatch_id") REFERENCES "public"."dispatches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mails" ADD CONSTRAINT "mails_offer_id_dispatch_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."dispatch_offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mails_ready_idx" ON "mails" USING btree ("run_at") WHERE "mails"."status" = 'waiting';