DROP INDEX "tickets_open_unit_category_idx";--> statement-breakpoint
CREATE INDEX "tickets_unit_category_idx" ON "tickets" USING btree ("unit_id","category");