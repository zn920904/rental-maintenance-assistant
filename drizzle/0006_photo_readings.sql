CREATE TABLE "appliances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"name" text NOT NULL,
	"brand" text NOT NULL,
	"model" text NOT NULL,
	"serial" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "photo_readings" (
	"conversation_id" uuid NOT NULL,
	"image_hash" text NOT NULL,
	"prompt_version" text NOT NULL,
	"model_id" text NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_readings_conversation_id_image_hash_prompt_version_model_id_pk" PRIMARY KEY("conversation_id","image_hash","prompt_version","model_id")
);
--> statement-breakpoint
ALTER TABLE "appliances" ADD CONSTRAINT "appliances_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_readings" ADD CONSTRAINT "photo_readings_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "appliances_unit_serial_uq" ON "appliances" USING btree ("unit_id","serial");