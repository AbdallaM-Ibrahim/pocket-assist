CREATE TABLE "recurring_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"is_variable" boolean DEFAULT false NOT NULL,
	"interval_unit" text DEFAULT 'month' NOT NULL,
	"interval_count" integer DEFAULT 1 NOT NULL,
	"anchor_day" integer NOT NULL,
	"next_due_date" date NOT NULL,
	"default_account_id" uuid,
	"category_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"last_paid_date" date,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "occurred_on" date;--> statement-breakpoint
UPDATE "transactions" SET "occurred_on" = ("occurred_at" AT TIME ZONE 'Africa/Cairo')::date WHERE "occurred_on" IS NULL;--> statement-breakpoint
ALTER TABLE "transactions" ALTER COLUMN "occurred_on" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "original_amount_minor" bigint;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "original_currency" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "recurring_item_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "recurring_occurrence_date" date;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "active_currencies" text[] DEFAULT ARRAY['EGP','USD','EUR']::text[] NOT NULL;--> statement-breakpoint
UPDATE "user_settings" us SET "active_currencies" = (SELECT ARRAY(SELECT DISTINCT c FROM unnest(us."active_currencies" || ARRAY[us."home_currency"] || COALESCE((SELECT array_agg(DISTINCT fa."currency") FROM "financial_accounts" fa WHERE fa."user_id" = us."user_id"), ARRAY[]::text[])) AS c));--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "recurring_items" ADD CONSTRAINT "recurring_items_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_items" ADD CONSTRAINT "recurring_items_default_account_id_financial_accounts_id_fk" FOREIGN KEY ("default_account_id") REFERENCES "public"."financial_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_items" ADD CONSTRAINT "recurring_items_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recurring_items_user_active_due_idx" ON "recurring_items" USING btree ("user_id","active","next_due_date");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_recurring_item_id_recurring_items_id_fk" FOREIGN KEY ("recurring_item_id") REFERENCES "public"."recurring_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_user_occurred_on_idx" ON "transactions" USING btree ("user_id","occurred_on","occurred_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_user_recurring_occurrence_uidx" ON "transactions" USING btree ("user_id","recurring_item_id","recurring_occurrence_date") WHERE "transactions"."recurring_item_id" IS NOT NULL AND "transactions"."deleted_at" IS NULL;