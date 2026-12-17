ALTER TABLE "user_settings" ADD COLUMN "dismissed_recap_week" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "last_celebrated_goal_milestone" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "last_celebrated_streak_milestone" integer DEFAULT 0 NOT NULL;