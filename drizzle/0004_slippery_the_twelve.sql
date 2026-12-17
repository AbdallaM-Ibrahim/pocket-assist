ALTER TABLE "periods" ADD COLUMN "safe_to_spend_after_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "periods" ADD COLUMN "sweep_skipped_incomplete" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "periods" ADD COLUMN "missing_rate_pairs" text[] DEFAULT ARRAY[]::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "onboarding_completed_at" timestamp with time zone;--> statement-breakpoint
INSERT INTO "user_settings" ("user_id", "onboarding_completed_at")
SELECT DISTINCT fa."user_id", now()
FROM "financial_accounts" fa
ON CONFLICT ("user_id") DO UPDATE
SET "onboarding_completed_at" = COALESCE("user_settings"."onboarding_completed_at", now());
