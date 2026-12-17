CREATE TABLE "catch_ups" (
	"id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"occurred_on" date NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "catch_ups_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"user_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"target_amount_minor" bigint NOT NULL,
	"target_date" date NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"start_date" date NOT NULL,
	"salary_transaction_id" uuid,
	"salary_amount_home_minor" bigint DEFAULT 0 NOT NULL,
	"bills_reserved_minor" bigint DEFAULT 0 NOT NULL,
	"credit_owed_minor" bigint DEFAULT 0 NOT NULL,
	"set_asides_minor" bigint DEFAULT 0 NOT NULL,
	"saving_minor" bigint DEFAULT 0 NOT NULL,
	"swept_minor" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pot_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"occurred_on" date NOT NULL,
	"period_id" uuid,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recurring_items" ADD COLUMN "starts_period" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "catch_up_id" uuid;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "minimum_monthly_saving_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "last_catch_up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "catch_ups" ADD CONSTRAINT "catch_ups_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "periods" ADD CONSTRAINT "periods_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pot_entries" ADD CONSTRAINT "pot_entries_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pot_entries" ADD CONSTRAINT "pot_entries_period_id_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."periods"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "periods_user_start_idx" ON "periods" USING btree ("user_id","start_date","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "periods_user_salary_tx_uidx" ON "periods" USING btree ("user_id","salary_transaction_id") WHERE "periods"."salary_transaction_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "pot_entries_user_date_idx" ON "pot_entries" USING btree ("user_id","occurred_on","created_at");--> statement-breakpoint
CREATE INDEX "pot_entries_user_period_idx" ON "pot_entries" USING btree ("user_id","period_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recurring_items_user_salary_uidx" ON "recurring_items" USING btree ("user_id") WHERE "recurring_items"."starts_period" = true AND "recurring_items"."active" = true;--> statement-breakpoint
CREATE INDEX "transactions_user_catch_up_idx" ON "transactions" USING btree ("user_id","catch_up_id");