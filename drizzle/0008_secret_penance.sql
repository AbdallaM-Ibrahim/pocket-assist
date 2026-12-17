ALTER TABLE "notification_sent_log" ALTER COLUMN "status" SET DEFAULT 'claimed';--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "last_test_notification_at" timestamp with time zone;