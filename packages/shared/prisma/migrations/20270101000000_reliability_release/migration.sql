-- Schema and data repair for the reliability release.
--
-- It applies completely or not at all: Prisma sends this file as one script, which
-- Postgres runs in one transaction. An explicit BEGIN would only make Prisma report
-- "current transaction is aborted" instead of the real error. By hand, use
-- psql --single-transaction. Stop the services first; the altered tables stay
-- locked until it finishes.
--
-- * Dropping generation_runs.workflow does not return disk space. Run
--   VACUUM FULL generation_runs afterwards; it cannot run in a transaction.
-- * Schedules run in the timezone of the server, set with TZ. users.timezone is no
--   longer read. The hours on the rules stay as typed.
-- * updated_at is left alone on repaired rows, so old failures do not show up as
--   new ones.
-- ---------------------------------------------------------------------------
-- New types, columns and tables
-- ---------------------------------------------------------------------------
CREATE TYPE "FilePublishState" AS ENUM ('pending', 'started', 'published', 'unknown', 'failed');

ALTER TABLE "deviations"
  ADD COLUMN "trashed_from" "DeviationStatus",
  ADD COLUMN "failed_at" TIMESTAMP(3);

ALTER TABLE "deviation_files"
  ADD COLUMN "stash_item_id" TEXT,
  ADD COLUMN "stash_outdated" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "da_deviation_id" TEXT,
  ADD COLUMN "da_url" TEXT,
  ADD COLUMN "publish_state" "FilePublishState" NOT NULL DEFAULT 'pending',
  ADD COLUMN "publish_started_at" TIMESTAMP(3);

ALTER TABLE "price_presets" ADD COLUMN "archived_at" TIMESTAMP(3);

ALTER TABLE "comfy_connections"
  ADD COLUMN "last_ok_at" TIMESTAMP(3),
  ADD COLUMN "unreachable_since" TIMESTAMP(3),
  ADD COLUMN "last_error" TEXT;

ALTER TABLE "generation_recipes"
  ADD COLUMN "paused_at" TIMESTAMP(3),
  ADD COLUMN "pause_reason" TEXT,
  ADD COLUMN "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "next_attempt_at" TIMESTAMP(3),
  ADD COLUMN "next_run_at" TIMESTAMP(3),
  ADD COLUMN "next_run_timezone" TEXT;

ALTER TABLE "generation_runs" ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 1;

-- Empty means "calculate from now", so this release triggers no catch-up runs.
ALTER TABLE "automation_schedule_rules"
  ADD COLUMN "next_run_at" TIMESTAMP(3),
  ADD COLUMN "next_run_timezone" TEXT;

ALTER TABLE "automation_schedule_occurrences" ADD COLUMN "timezone" TEXT;

ALTER TABLE "automation_execution_logs" ADD COLUMN "rule_id" TEXT;

CREATE TABLE "storage_deletions" (
  "id" TEXT NOT NULL,
  "storage_key" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "storage_deletions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "generation_workflows" (
  "user_id" TEXT NOT NULL,
  "workflow_hash" TEXT NOT NULL,
  "workflow" JSONB NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "generation_workflows_pkey" PRIMARY KEY ("user_id", "workflow_hash")
);

-- ---------------------------------------------------------------------------
-- Per-file publishing results, copied from the post
-- ---------------------------------------------------------------------------

-- The old code only marked a post published once every file had gone out.
UPDATE "deviation_files" f
SET "publish_state" = 'published'
FROM "deviations" d
WHERE d."id" = f."deviation_id" AND d."status" = 'published';

-- Posts only kept the ids of one file, the first in publishing order.
UPDATE "deviation_files" f
SET
  "stash_item_id" = d."stash_item_id",
  "da_deviation_id" = d."deviation_id",
  "da_url" = d."deviation_url",
  "publish_state" = CASE
    WHEN d."status" = 'published' OR d."deviation_id" IS NOT NULL
      THEN 'published'::"FilePublishState"
    ELSE f."publish_state"
  END
FROM (
  SELECT DISTINCT ON ("deviation_id") "id", "deviation_id"
  FROM "deviation_files"
  ORDER BY "deviation_id", "sort_order", "created_at", "id"
) first_file
JOIN "deviations" d ON d."id" = first_file."deviation_id"
WHERE f."id" = first_file."id"
  AND (d."stash_item_id" IS NOT NULL OR d."deviation_id" IS NOT NULL);

-- Posts that may already be live without a record of it: `unknown`, which nothing
-- publishes until the artist answers. Outside Sta.sh-only mode the old code made the
-- publish call right after saving the Sta.sh item, so an item without a result means
-- that the call was made, or may have been. A staged draft (stashed_at) only counts if
-- it was tried again after staging. In multiple mode the saved item can belong to any
-- file, so all of them count. This reads the dates and tries, so it must run before
-- they are cleared below.
UPDATE "deviation_files" f
SET "publish_state" = 'unknown'
FROM "deviations" d
WHERE d."id" = f."deviation_id"
  AND d."stash_item_id" IS NOT NULL
  AND d."deviation_id" IS NULL
  AND NOT d."stash_only"
  AND d."status" IN ('draft', 'scheduled', 'uploading', 'publishing', 'failed', 'trashed')
  AND (
    d."stashed_at" IS NULL
    OR d."last_retry_at" > d."stashed_at"
    OR (d."status" = 'draft' AND d."scheduled_at" IS NOT NULL)
  )
  AND (
    d."upload_mode" = 'multiple'
    OR f."id" = (
      SELECT first_file."id"
      FROM "deviation_files" first_file
      WHERE first_file."deviation_id" = d."id"
      ORDER BY first_file."sort_order", first_file."created_at", first_file."id"
      LIMIT 1
    )
  );

-- As drafts they would stay hidden, so they wait with the failed posts. Scheduled ones
-- get there by themselves when their job finds the unknown file.
UPDATE "deviations" d
SET
  "status" = 'failed',
  "scheduled_at" = NULL,
  "actual_publish_at" = NULL,
  "jitter_seconds" = 0,
  "execution_lock_id" = NULL,
  "execution_locked_at" = NULL,
  "error_message" = coalesce(
    nullif(btrim(d."error_message"), ''),
    'This post may already be live on DeviantArt.'
  )
WHERE d."status" = 'draft'
  AND EXISTS (
    SELECT 1 FROM "deviation_files" f
    WHERE f."deviation_id" = d."id" AND f."publish_state" = 'unknown'
  );

-- ---------------------------------------------------------------------------
-- Drafts left with a date, which could not be scheduled, published or discarded
-- ---------------------------------------------------------------------------

-- With a saved error: a post that failed. Only clearing the date would let
-- automations publish it unasked, so it waits as failed with its error. The
-- execution lock goes too: nothing is running, and a stale one blocks a retry.
UPDATE "deviations"
SET
  "status" = 'failed',
  "scheduled_at" = NULL,
  "actual_publish_at" = NULL,
  "jitter_seconds" = 0,
  "execution_lock_id" = NULL,
  "execution_locked_at" = NULL
WHERE "status" = 'draft'
  AND "scheduled_at" IS NOT NULL
  AND btrim(coalesce("error_message", '')) <> '';

-- The last try is the best known time of an old failure.
UPDATE "deviations"
SET "failed_at" = coalesce("last_retry_at", "updated_at")
WHERE "status" = 'failed';

-- Without one: a date was picked but the draft was never scheduled.
UPDATE "deviations"
SET "scheduled_at" = NULL, "actual_publish_at" = NULL, "jitter_seconds" = 0
WHERE "status" = 'draft'
  AND ("scheduled_at" IS NOT NULL OR "actual_publish_at" IS NOT NULL OR "jitter_seconds" <> 0);

-- retry_count now limits the tries of a post. The old code left it as it was when a
-- post was scheduled again, so posts on their way out start with all their tries.
UPDATE "deviations"
SET "retry_count" = 0
WHERE "status" IN ('scheduled', 'publishing') AND "retry_count" <> 0;

-- ---------------------------------------------------------------------------
-- Generators
-- ---------------------------------------------------------------------------

-- Failures in a row = failed or timed-out runs since the last completed one.
UPDATE "generation_recipes" g
SET "consecutive_failures" = (
  SELECT count(*)
  FROM "generation_runs" r
  WHERE r."recipe_id" = g."id"
    AND r."status" IN ('failed', 'timed_out')
    AND r."created_at" > coalesce(
      (
        SELECT max(c."created_at")
        FROM "generation_runs" c
        WHERE c."recipe_id" = g."id" AND c."status" = 'completed'
      ),
      '-infinity'::timestamp
    )
);

-- Pause every automatic generator whose last 3 finished runs all failed. Three is
-- also the number of failures in a row after which the app pauses a generator.
-- Finished means completed, failed or timed out; cancelled runs say nothing about
-- the workflow. A generator with fewer than 3 finished runs is left running.
UPDATE "generation_recipes" g
SET
  "paused_at" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
  "pause_reason" = 'The last 3 runs failed.'
    || coalesce(' Last error: ' || left(last_runs."last_error", 500), '')
FROM (
  SELECT
    recipe."id",
    count(*) FILTER (WHERE recent."status" <> 'completed') AS "failures",
    (array_agg(recent."error_message" ORDER BY recent."created_at" DESC, recent."id" DESC))[1]
      AS "last_error"
  FROM "generation_recipes" recipe
  CROSS JOIN LATERAL (
    SELECT r."id", r."status", r."error_message", r."created_at"
    FROM "generation_runs" r
    WHERE r."recipe_id" = recipe."id" AND r."status" IN ('completed', 'failed', 'timed_out')
    ORDER BY r."created_at" DESC, r."id" DESC
    LIMIT 3
  ) recent
  WHERE recipe."trigger_mode" <> 'manual'
  GROUP BY recipe."id"
) last_runs
WHERE g."id" = last_runs."id" AND last_runs."failures" = 3;

-- ---------------------------------------------------------------------------
-- One stored workflow per user and hash
-- ---------------------------------------------------------------------------

-- Choose the runs by id first. Selecting or sorting the workflows themselves
-- would read every stored copy, which can be many gigabytes.
CREATE TEMPORARY TABLE "picked_runs" ON COMMIT DROP AS
SELECT min("id") AS "id", min("created_at") AS "first_used_at"
FROM "generation_runs"
GROUP BY "user_id", "workflow_hash";
ANALYZE "picked_runs";

INSERT INTO "generation_workflows" ("user_id", "workflow_hash", "workflow", "created_at")
SELECT r."user_id", r."workflow_hash", r."workflow", p."first_used_at"
FROM "picked_runs" p
JOIN "generation_runs" r ON r."id" = p."id";

DO $$
DECLARE
  missing BIGINT;
BEGIN
  SELECT count(*) INTO missing
  FROM "generation_runs" r
  LEFT JOIN "generation_workflows" w
    ON w."user_id" = r."user_id" AND w."workflow_hash" = r."workflow_hash"
  WHERE w."user_id" IS NULL;

  IF missing > 0 THEN
    RAISE EXCEPTION '% generation run(s) have no stored workflow; nothing was changed', missing;
  END IF;
END
$$;

ALTER TABLE "generation_runs" DROP COLUMN "workflow";

-- ---------------------------------------------------------------------------
-- Indexes and foreign keys
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "storage_deletions_storage_key_key" ON "storage_deletions"("storage_key");
CREATE INDEX "storage_deletions_next_attempt_at_idx" ON "storage_deletions"("next_attempt_at");
CREATE UNIQUE INDEX "deviation_files_da_deviation_id_key" ON "deviation_files"("da_deviation_id");
CREATE INDEX "generation_runs_user_id_workflow_hash_idx"
  ON "generation_runs"("user_id", "workflow_hash");
CREATE INDEX "automation_execution_logs_rule_id_executed_at_idx"
  ON "automation_execution_logs"("rule_id", "executed_at");

ALTER TABLE "generation_workflows"
  ADD CONSTRAINT "generation_workflows_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "generation_runs"
  ADD CONSTRAINT "generation_runs_user_id_workflow_hash_fkey"
  FOREIGN KEY ("user_id", "workflow_hash")
  REFERENCES "generation_workflows"("user_id", "workflow_hash")
  ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "automation_execution_logs"
  ADD CONSTRAINT "automation_execution_logs_rule_id_fkey"
  FOREIGN KEY ("rule_id") REFERENCES "automation_schedule_rules"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- MCP agents: keys, the accounts they cover, requests and activity
-- ---------------------------------------------------------------------------
-- Only additions. No key exists until somebody creates one, so nothing opens by itself.
CREATE TYPE "AgentPermission" AS ENUM ('edit', 'schedule', 'publish', 'automations');
CREATE TYPE "AgentRequestKind" AS ENUM ('publish_now', 'upload');
CREATE TYPE "AgentRequestState" AS ENUM ('waiting', 'approved', 'refused', 'expired', 'cancelled', 'done', 'failed');
CREATE TYPE "AgentCallResult" AS ENUM ('running', 'done', 'partial', 'refused', 'failed');
ALTER TABLE "deviations" ADD COLUMN "scheduled_by_agent_key_id" TEXT;

CREATE TABLE "agent_keys" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "key_hash" TEXT NOT NULL,
  "key_prefix" TEXT NOT NULL,
  "permissions" "AgentPermission"[],
  "calls_per_minute" INTEGER NOT NULL DEFAULT 120,
  "posts_per_day" INTEGER NOT NULL DEFAULT 50,
  "publish_needs_approval" BOOLEAN NOT NULL DEFAULT true,
  "posts_used" INTEGER NOT NULL DEFAULT 0,
  "posts_used_on" DATE,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "last_used_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_at" TIMESTAMP(3),
  CONSTRAINT "agent_keys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "agent_key_accounts" (
  "key_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "opted_out_at" TIMESTAMP(3),
  CONSTRAINT "agent_key_accounts_pkey" PRIMARY KEY ("key_id","user_id")
);

CREATE TABLE "agent_requests" (
  "id" TEXT NOT NULL,
  "key_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "request_id" TEXT NOT NULL,
  "kind" "AgentRequestKind" NOT NULL,
  "state" "AgentRequestState" NOT NULL DEFAULT 'waiting',
  "post_ids" TEXT[],
  "details" JSONB,
  "result" JSONB,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "decided_by_id" TEXT,
  "decided_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "agent_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "agent_activity" (
  "id" TEXT NOT NULL,
  "key_id" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "result" "AgentCallResult" NOT NULL DEFAULT 'running',
  "message" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMP(3),
  CONSTRAINT "agent_activity_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "agent_activity_accounts" (
  "activity_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "post_ids" TEXT[],
  "refused_post_ids" TEXT[],
  CONSTRAINT "agent_activity_accounts_pkey" PRIMARY KEY ("activity_id","user_id")
);

CREATE UNIQUE INDEX "agent_keys_key_hash_key" ON "agent_keys"("key_hash");
CREATE INDEX "agent_keys_user_id_idx" ON "agent_keys"("user_id");
CREATE INDEX "agent_key_accounts_user_id_idx" ON "agent_key_accounts"("user_id");
CREATE INDEX "agent_requests_user_id_state_idx" ON "agent_requests"("user_id", "state");
CREATE INDEX "agent_requests_state_expires_at_idx" ON "agent_requests"("state", "expires_at");
CREATE UNIQUE INDEX "agent_requests_key_id_request_id_key" ON "agent_requests"("key_id", "request_id");
CREATE INDEX "agent_activity_key_id_created_at_idx" ON "agent_activity"("key_id", "created_at");
CREATE INDEX "agent_activity_created_at_idx" ON "agent_activity"("created_at");
CREATE INDEX "agent_activity_accounts_user_id_idx" ON "agent_activity_accounts"("user_id");
CREATE INDEX "deviations_scheduled_by_agent_key_id_idx" ON "deviations"("scheduled_by_agent_key_id");
ALTER TABLE "deviations"
  ADD CONSTRAINT "deviations_scheduled_by_agent_key_id_fkey"
  FOREIGN KEY ("scheduled_by_agent_key_id") REFERENCES "agent_keys"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "agent_keys"
  ADD CONSTRAINT "agent_keys_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_key_accounts"
  ADD CONSTRAINT "agent_key_accounts_key_id_fkey"
  FOREIGN KEY ("key_id") REFERENCES "agent_keys"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_key_accounts"
  ADD CONSTRAINT "agent_key_accounts_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_requests"
  ADD CONSTRAINT "agent_requests_key_id_fkey"
  FOREIGN KEY ("key_id") REFERENCES "agent_keys"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_requests"
  ADD CONSTRAINT "agent_requests_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_requests"
  ADD CONSTRAINT "agent_requests_decided_by_id_fkey"
  FOREIGN KEY ("decided_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "agent_activity"
  ADD CONSTRAINT "agent_activity_key_id_fkey"
  FOREIGN KEY ("key_id") REFERENCES "agent_keys"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_activity_accounts"
  ADD CONSTRAINT "agent_activity_accounts_activity_id_fkey"
  FOREIGN KEY ("activity_id") REFERENCES "agent_activity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_activity_accounts"
  ADD CONSTRAINT "agent_activity_accounts_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
