-- Add ComfyUI workflow orchestration, proactive draft replenishment, and
-- idempotent upload correlation.
BEGIN;

CREATE TYPE "GenerationTriggerMode" AS ENUM (
  'manual',
  'inventory',
  'scheduled_inventory',
  'scheduled_batch'
);

CREATE TYPE "GenerationOutputPolicy" AS ENUM ('manual_review', 'direct_to_draft');
CREATE TYPE "GenerationRunTrigger" AS ENUM ('manual', 'inventory', 'scheduled');
CREATE TYPE "GenerationRunStatus" AS ENUM (
  'queued',
  'submitted',
  'completed',
  'failed',
  'timed_out',
  'cancelled'
);

CREATE TABLE "comfy_connections" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "base_url" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "comfy_connections_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "generation_recipes" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "workflow" JSONB NOT NULL,
  "workflow_hash" TEXT NOT NULL,
  "workflow_version" INTEGER NOT NULL DEFAULT 1,
  "trigger_mode" "GenerationTriggerMode" NOT NULL DEFAULT 'manual',
  "output_policy" "GenerationOutputPolicy" NOT NULL DEFAULT 'manual_review',
  "low_watermark" INTEGER NOT NULL DEFAULT 5,
  "target_stock" INTEGER NOT NULL DEFAULT 10,
  "scheduled_quantity" INTEGER NOT NULL DEFAULT 1,
  "schedule_time" TEXT,
  "days_of_week" JSONB,
  "max_per_run" INTEGER NOT NULL DEFAULT 5,
  "max_per_day" INTEGER NOT NULL DEFAULT 20,
  "cooldown_minutes" INTEGER NOT NULL DEFAULT 30,
  "timeout_minutes" INTEGER NOT NULL DEFAULT 180,
  "last_triggered_at" TIMESTAMP(3),
  "is_evaluating" BOOLEAN NOT NULL DEFAULT false,
  "last_evaluation_lock" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "generation_recipes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "generation_runs" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "recipe_id" TEXT NOT NULL,
  "output_key" TEXT NOT NULL,
  "status" "GenerationRunStatus" NOT NULL DEFAULT 'queued',
  "trigger" "GenerationRunTrigger" NOT NULL,
  "workflow" JSONB NOT NULL,
  "workflow_hash" TEXT NOT NULL,
  "workflow_version" INTEGER NOT NULL,
  "output_policy" "GenerationOutputPolicy" NOT NULL,
  "comfy_prompt_id" TEXT,
  "error_message" TEXT,
  "submitted_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "generation_runs_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "deviations"
  ADD COLUMN "generation_run_id" TEXT,
  ADD COLUMN "generation_output_key" TEXT;

CREATE UNIQUE INDEX "comfy_connections_user_id_name_key"
  ON "comfy_connections"("user_id", "name");
CREATE INDEX "comfy_connections_user_id_enabled_idx"
  ON "comfy_connections"("user_id", "enabled");

CREATE UNIQUE INDEX "generation_recipes_user_id_name_key"
  ON "generation_recipes"("user_id", "name");
CREATE INDEX "generation_recipes_user_id_enabled_idx"
  ON "generation_recipes"("user_id", "enabled");
CREATE INDEX "generation_recipes_connection_id_idx"
  ON "generation_recipes"("connection_id");

CREATE UNIQUE INDEX "generation_runs_output_key_key" ON "generation_runs"("output_key");
CREATE UNIQUE INDEX "generation_runs_comfy_prompt_id_key"
  ON "generation_runs"("comfy_prompt_id");
CREATE INDEX "generation_runs_user_id_status_created_at_idx"
  ON "generation_runs"("user_id", "status", "created_at");
CREATE INDEX "generation_runs_recipe_id_status_created_at_idx"
  ON "generation_runs"("recipe_id", "status", "created_at");

CREATE UNIQUE INDEX "deviations_generation_run_id_key" ON "deviations"("generation_run_id");
CREATE UNIQUE INDEX "deviations_generation_output_key_key"
  ON "deviations"("generation_output_key");

ALTER TABLE "comfy_connections"
  ADD CONSTRAINT "comfy_connections_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "generation_recipes"
  ADD CONSTRAINT "generation_recipes_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "generation_recipes"
  ADD CONSTRAINT "generation_recipes_connection_id_fkey"
  FOREIGN KEY ("connection_id") REFERENCES "comfy_connections"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "generation_runs"
  ADD CONSTRAINT "generation_runs_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "generation_runs"
  ADD CONSTRAINT "generation_runs_recipe_id_fkey"
  FOREIGN KEY ("recipe_id") REFERENCES "generation_recipes"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "deviations"
  ADD CONSTRAINT "deviations_generation_run_id_fkey"
  FOREIGN KEY ("generation_run_id") REFERENCES "generation_runs"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
