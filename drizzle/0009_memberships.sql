CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"unit_id" uuid,
	"property_id" uuid,
	"vendor_id" uuid,
	CONSTRAINT "memberships_one_thing" CHECK (num_nonnulls("memberships"."unit_id", "memberships"."property_id", "memberships"."vendor_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_unit_uq" ON "memberships" USING btree ("user_id","unit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_property_uq" ON "memberships" USING btree ("user_id","property_id");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_vendor_uq" ON "memberships" USING btree ("user_id","vendor_id");