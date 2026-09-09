-- Add a distinct lifecycle state for uploads that reached DeviantArt Sta.sh
-- but have not yet been submitted to a public or subscriber destination.
ALTER TYPE "DeviationStatus" ADD VALUE 'stashed';

CREATE TYPE "AutomationKind" AS ENUM ('publishing', 'subscription');
CREATE TYPE "SubscriptionQueueStatus" AS ENUM (
  'pending',
  'processing',
  'completed',
  'failed',
  'needs_attention',
  'skipped'
);

ALTER TABLE "deviations"
  ADD COLUMN "stashed_at" TIMESTAMP(3);

ALTER TABLE "automations"
  ADD COLUMN "kind" "AutomationKind" NOT NULL DEFAULT 'publishing',
  ADD COLUMN "subscription_tier_id" TEXT,
  ADD COLUMN "subscription_tier_name" TEXT,
  ADD COLUMN "subscription_dry_run" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "subscription_queue" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "deviation_id" TEXT NOT NULL,
  "automation_id" TEXT,
  "target_tier_id" TEXT,
  "target_tier_name" TEXT NOT NULL,
  "dry_run" BOOLEAN NOT NULL DEFAULT true,
  "idempotency_key" TEXT NOT NULL,
  "status" "SubscriptionQueueStatus" NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_attempt_at" TIMESTAMP(3),
  "processing_by" TEXT,
  "locked_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "error_message" TEXT,
  "error_details" JSONB,
  "result" JSONB,
  "screenshot_key" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "subscription_queue_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "subscription_queue_idempotency_key_key"
  ON "subscription_queue"("idempotency_key");
CREATE INDEX "subscription_queue_user_id_status_created_at_idx"
  ON "subscription_queue"("user_id", "status", "created_at");
CREATE INDEX "subscription_queue_status_locked_at_idx"
  ON "subscription_queue"("status", "locked_at");
CREATE INDEX "subscription_queue_automation_id_idx"
  ON "subscription_queue"("automation_id");

ALTER TABLE "subscription_queue"
  ADD CONSTRAINT "subscription_queue_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_queue"
  ADD CONSTRAINT "subscription_queue_deviation_id_fkey"
  FOREIGN KEY ("deviation_id") REFERENCES "deviations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_queue"
  ADD CONSTRAINT "subscription_queue_automation_id_fkey"
  FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
