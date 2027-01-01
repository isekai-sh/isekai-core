-- After the update: is every row of the list still there, and is every change one that the
-- migration is meant to make? Run it right after the migration, before anything else. Only reads.
--
-- It works out on its own what each row should look like now, and compares that with what is
-- there. So it also finds a migration that does too much.
\set expect after
\set quiet_database 0
\ir guard.sql
\set list first
\set load_second 0
\ir load.sql

DO $$
BEGIN
  IF to_regclass('isekai_ops.time_conversions') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM isekai_ops.time_conversions WHERE undone_at IS NULL) THEN
      RAISE EXCEPTION 'STOP: the times of the automations have been converted since. This check only fits right after the migration.';
    END IF;
  END IF;
END
$$;

CREATE TEMPORARY TABLE now_there ("table" text, "id" text, "hash" text, "row" jsonb);
CREATE TEMPORARY TABLE expected ("table" text, "id" text, "hash" text, "row" jsonb);
CREATE TEMPORARY TABLE differences ("table" text, "id" text, "what" text);
CREATE TEMPORARY TABLE intended ("what" text, "rows" bigint);

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT :'first'::jsonb -> 'tables' AS tables
\gset
\set before 'INSERT INTO pg_temp.now_there '
\set after ''
\ir rows.sql

-- ---------------------------------------------------------------------------
-- What should be there
-- ---------------------------------------------------------------------------

INSERT INTO pg_temp.expected
SELECT "table", "id", "hash", "row" FROM pg_temp.first
WHERE "table" NOT IN ('deviations', 'automations', 'automation_schedule_rules',
  'automation_default_values', 'workflows in use');

-- Posts. What decides about a post, such as its Sta.sh id, is in the hash and must not change, so
-- it can be read from the post as it is now.
INSERT INTO pg_temp.expected
SELECT 'deviations', p.id, p.hash, p.row || CASE
  WHEN p.may_be_live OR (p.is_dated_draft AND p.error IS NOT NULL) THEN jsonb_build_object(
    'status', 'failed', 'scheduled_at', NULL, 'actual_publish_at', NULL, 'jitter_seconds', 0,
    'execution_lock_id', NULL, 'execution_locked_at', NULL,
    'error_message', CASE
      WHEN p.may_be_live THEN coalesce(p.error, 'This post may already be live on DeviantArt.')
      ELSE p.row ->> 'error_message'
    END
  )
  WHEN p.row ->> 'status' = 'draft'
    THEN '{"scheduled_at": null, "actual_publish_at": null, "jitter_seconds": 0}'::jsonb
  WHEN p.row ->> 'status' IN ('scheduled', 'publishing') THEN '{"retry_count": 0}'::jsonb
  ELSE '{}'::jsonb
END
FROM (
  SELECT
    b."id", b."hash", b."row",
    nullif(btrim(b."row" ->> 'error_message'), '') AS error,
    b."row" ->> 'status' = 'draft' AND b."row" ->> 'scheduled_at' IS NOT NULL AS is_dated_draft,
    coalesce(
      b."row" ->> 'status' = 'draft'
        AND d.stash_item_id IS NOT NULL AND d.deviation_id IS NULL AND NOT d.stash_only
        AND (d.stashed_at IS NULL OR b."row" ->> 'scheduled_at' IS NOT NULL
          OR coalesce(d.last_retry_at > d.stashed_at, false))
        AND EXISTS (SELECT 1 FROM deviation_files f WHERE f.deviation_id = d.id),
      false
    ) AS may_be_live
  FROM pg_temp.first b
  LEFT JOIN deviations d ON d.id = b."id"
  WHERE b."table" = 'deviations'
) p;

-- Automations for subscribers that only practised are off now
INSERT INTO pg_temp.expected
SELECT "table", "id", "hash", "row" || jsonb_build_object(
  'subscription_dry_run', false,
  'enabled', ("row" ->> 'enabled')::boolean
    AND NOT ("row" ->> 'kind' = 'subscription' AND ("row" ->> 'subscription_dry_run')::boolean)
)
FROM pg_temp.first WHERE "table" = 'automations';

-- Rules with a daily number are replaced, which is checked further down
INSERT INTO pg_temp.expected
SELECT "table", "id", "hash", "row" || '{"daily_quota": null}'::jsonb
FROM pg_temp.first WHERE "table" = 'automation_schedule_rules' AND "row" ->> 'type' <> 'daily_quota';

-- On is always set now. Off "if empty" never did anything and is removed.
INSERT INTO pg_temp.expected
SELECT "table", "id", "hash", "row" || CASE
  WHEN is_switch AND "row" -> 'value' = 'true' THEN '{"apply_if_empty": false}'::jsonb
  ELSE '{}'::jsonb
END
FROM (
  SELECT *, "row" ->> 'field_name' IN ('isMature', 'allowComments', 'allowFreeDownload',
    'isAiGenerated', 'noAi', 'addWatermark') AS is_switch
  FROM pg_temp.first WHERE "table" = 'automation_default_values'
) v
WHERE NOT (is_switch AND "row" -> 'value' = 'false' AND ("row" ->> 'apply_if_empty')::boolean);

-- ---------------------------------------------------------------------------
-- Rows that are gone, new or not as expected
-- ---------------------------------------------------------------------------
INSERT INTO pg_temp.differences
SELECT coalesce(e."table", n."table"), coalesce(e."id", n."id"), CASE
  WHEN n."id" IS NULL THEN 'is gone'
  WHEN e."id" IS NULL THEN 'was not there before'
  WHEN e."row" <> n."row" THEN (
    SELECT string_agg(format('%s should be %s but is %s', x.key, x.value, n."row" -> x.key), ', ')
    FROM jsonb_each(e."row") x WHERE x.value IS DISTINCT FROM n."row" -> x.key
  )
  ELSE 'has changed in a column that the update must leave alone'
END
FROM pg_temp.expected e
FULL JOIN pg_temp.now_there n USING ("table", "id")
WHERE (e."id" IS NULL OR n."id" IS NULL OR e."hash" <> n."hash" OR e."row" <> n."row")
  -- Times made from a daily number
  AND NOT (e."id" IS NULL AND n."table" = 'automation_schedule_rules'
    AND n."row" ->> 'type' = 'fixed_time' AND n."row" -> 'daily_quota' <> 'null');

-- ---------------------------------------------------------------------------
-- What the update adds
-- ---------------------------------------------------------------------------

-- Every daily number has as many posts a day as before, on the same days
INSERT INTO pg_temp.differences
SELECT 'automation_schedule_rules', q."id", format(
  'was %s a day and is now %s post(s) at %s time(s) a day', q.number, coalesce(t.posts, 0), t.times
)
FROM (
  SELECT "id", "row", coalesce(("row" ->> 'daily_quota')::int, 0) AS number
  FROM pg_temp.first
  WHERE "table" = 'automation_schedule_rules' AND "row" ->> 'type' = 'daily_quota'
) q
CROSS JOIN LATERAL (
  SELECT count(*) AS times, sum(r.deviations_per_interval) AS posts,
    count(DISTINCT r.time_of_day) AS different_times
  FROM generate_series(0, least(q.number, 24) - 1) AS i
  JOIN automation_schedule_rules r ON r.id = md5(q."id" || ':' || i)::uuid::text
  WHERE r.type = 'fixed_time' AND r.time_of_day ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND r.deviations_per_interval >= 1 AND r.next_run_at IS NULL
    AND r.automation_id = q."row" ->> 'automation_id'
    AND r.daily_quota = q.number
    AND coalesce(r.days_of_week, 'null') = q."row" -> 'days_of_week'
    AND r.priority = (q."row" ->> 'priority')::int
    AND r.enabled = (q."row" ->> 'enabled')::boolean
) t
WHERE q.number > 0
  AND (coalesce(t.posts, 0) <> q.number OR t.times <> least(q.number, 24) OR t.different_times <> t.times);

INSERT INTO pg_temp.differences
SELECT 'automation_schedule_rules', r.id, 'is a daily time that no earlier rule explains'
FROM automation_schedule_rules r
WHERE r.daily_quota IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM pg_temp.first q
  CROSS JOIN LATERAL generate_series(0, least(r.daily_quota, 24) - 1) AS i
  WHERE q."table" = 'automation_schedule_rules' AND q."row" ->> 'type' = 'daily_quota'
    AND q."row" ->> 'automation_id' = r.automation_id
    AND md5(q."id" || ':' || i)::uuid::text = r.id
);

-- Whoever has changed automations is told
INSERT INTO pg_temp.differences
SELECT 'automations', a.id, 'has no notice about its change'
FROM automations a
WHERE a.notice IS NULL AND (
  EXISTS (SELECT 1 FROM pg_temp.first b WHERE b."table" = 'automations' AND b."id" = a.id
    AND b."row" ->> 'kind' = 'subscription' AND (b."row" ->> 'subscription_dry_run')::boolean)
  OR EXISTS (SELECT 1 FROM automation_schedule_rules r
    WHERE r.automation_id = a.id AND r.daily_quota IS NOT NULL AND r.enabled)
);

-- What is known about each file. This decides whether anything may send it again.
INSERT INTO pg_temp.differences
SELECT 'deviation_files', f.id, format('is marked as %s and should be %s', f.publish_state, f.wanted)
FROM (
  SELECT f.id, f.publish_state::text, CASE
    WHEN d.status = 'published' OR (f.is_first AND d.deviation_id IS NOT NULL) THEN 'published'
    WHEN d.stash_item_id IS NOT NULL AND d.deviation_id IS NULL AND NOT d.stash_only
      AND b."row" ->> 'status' IN ('draft', 'scheduled', 'uploading', 'publishing', 'failed', 'trashed')
      AND (d.stashed_at IS NULL OR coalesce(d.last_retry_at > d.stashed_at, false)
        OR (b."row" ->> 'status' = 'draft' AND b."row" ->> 'scheduled_at' IS NOT NULL))
      AND (d.upload_mode = 'multiple' OR f.is_first) THEN 'unknown'
    ELSE 'pending'
  END AS wanted
  FROM (
    SELECT *, row_number() OVER (PARTITION BY deviation_id ORDER BY sort_order, created_at, id) = 1
      AS is_first
    FROM deviation_files
  ) f
  JOIN deviations d ON d.id = f.deviation_id
  JOIN pg_temp.first b ON b."table" = 'deviations' AND b."id" = d.id
) f
WHERE f.publish_state <> f.wanted;

INSERT INTO pg_temp.differences
SELECT 'deviation_files', f.id, 'does not have the DeviantArt ids of its post'
FROM (
  SELECT DISTINCT ON (deviation_id) * FROM deviation_files
  ORDER BY deviation_id, sort_order, created_at, id
) f
JOIN deviations d ON d.id = f.deviation_id
WHERE (f.stash_item_id, f.da_deviation_id, f.da_url)
  IS DISTINCT FROM (d.stash_item_id, d.deviation_id, d.deviation_url)
  AND (d.stash_item_id IS NOT NULL OR d.deviation_id IS NOT NULL);

INSERT INTO pg_temp.differences
SELECT 'sale_queue', s.id, format('is in %s and its saved price in %s', s.currency, p.currency)
FROM sale_queue s LEFT JOIN price_presets p ON p.id = s.price_preset_id
WHERE s.currency IS DISTINCT FROM p.currency;

INSERT INTO pg_temp.differences
SELECT 'automation_execution_logs', id, 'has another planned time than when it ran'
FROM automation_execution_logs WHERE planned_for <> executed_at;

-- Nothing may run at once because the update gave it a time
INSERT INTO pg_temp.differences
SELECT 'automation_schedule_rules', id, 'has a next run already. Has the new publisher been started?'
FROM automation_schedule_rules WHERE next_run_at IS NOT NULL;

INSERT INTO pg_temp.differences
SELECT 'generation_recipes', g.id, CASE WHEN g.paused_at IS NULL
  THEN 'should be paused, its last 3 runs failed' ELSE 'should not be paused' END
FROM generation_recipes g
CROSS JOIN LATERAL (
  SELECT count(*) = 3 AS failing
  FROM (
    SELECT r.status FROM generation_runs r
    WHERE r.recipe_id = g.id AND r.status IN ('completed', 'failed', 'timed_out')
    ORDER BY r.created_at DESC, r.id DESC LIMIT 3
  ) last_runs
  WHERE last_runs.status <> 'completed'
) runs
WHERE (g.paused_at IS NOT NULL) <> (runs.failing AND g.trigger_mode <> 'manual');

INSERT INTO pg_temp.differences
SELECT 'generation_workflows', coalesce(b."id", w.user_id || ' ' || w.workflow_hash),
  CASE WHEN b."id" IS NULL THEN 'is not used by any run' ELSE 'is gone' END
FROM (SELECT "id" FROM pg_temp.first WHERE "table" = 'workflows in use') b
FULL JOIN generation_workflows w ON b."id" = w.user_id || ' ' || w.workflow_hash
WHERE b."id" IS NULL OR w.user_id IS NULL;

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------
INSERT INTO pg_temp.intended
SELECT x."what", count(*) FROM (
  SELECT CASE
    WHEN e."row" ->> 'status' <> b."row" ->> 'status' THEN 'drafts with a date or that may be live, now Failed'
    WHEN b."row" ->> 'status' = 'draft' THEN 'drafts whose old date was cleared'
    ELSE 'posts on their way that have all their tries again'
  END AS "what"
  FROM pg_temp.first b JOIN pg_temp.expected e USING ("table", "id")
  WHERE b."table" = 'deviations' AND b."row" <> e."row"
  UNION ALL
  SELECT 'automations that only practised, now Off'
  FROM pg_temp.first b JOIN pg_temp.expected e USING ("table", "id")
  WHERE b."table" = 'automations' AND b."row" -> 'enabled' <> e."row" -> 'enabled'
  UNION ALL
  SELECT 'daily numbers that became times' FROM pg_temp.first
  WHERE "table" = 'automation_schedule_rules' AND "row" ->> 'type' = 'daily_quota'
  UNION ALL
  SELECT 'default values that are always set now'
  FROM pg_temp.first b JOIN pg_temp.expected e USING ("table", "id")
  WHERE b."table" = 'automation_default_values' AND b."row" <> e."row"
  UNION ALL
  SELECT 'default values without effect, removed' FROM pg_temp.first b
  WHERE b."table" = 'automation_default_values' AND NOT EXISTS (
    SELECT 1 FROM pg_temp.expected e WHERE e."table" = b."table" AND e."id" = b."id")
  UNION ALL
  SELECT 'posts that may already be live and wait for an answer'
  FROM (SELECT DISTINCT deviation_id FROM deviation_files WHERE publish_state = 'unknown') f
  UNION ALL
  SELECT 'generators that are paused now' FROM generation_recipes WHERE paused_at IS NOT NULL
) x GROUP BY x."what";

\echo 'Rows compared:'
-- Generation runs are counted in groups
SELECT "table" AS "Table", sum(coalesce(("row" ->> 'runs')::bigint, 1)) AS "Before", (
  SELECT sum(coalesce((n."row" ->> 'runs')::bigint, 1)) FROM pg_temp.now_there n WHERE n."table" = b."table"
) AS "Now"
FROM pg_temp.first b WHERE "table" <> 'workflows in use' GROUP BY "table" ORDER BY "table";
\echo 'Changes that the update is meant to make:'
SELECT "what" AS "Change", "rows" AS "Number" FROM pg_temp.intended ORDER BY "what";

SELECT EXISTS (SELECT 1 FROM pg_temp.differences) AS show_differences
\gset
\if :show_differences
  \echo 'NOT EXPECTED (at most 50 are shown):'
  SELECT "table" AS "Table", "id" AS "Id", "what" AS "What" FROM pg_temp.differences
  ORDER BY "table", "id", "what" LIMIT 50;
\endif

DO $$
DECLARE
  total bigint := (SELECT count(*) FROM pg_temp.differences);
BEGIN
  IF total > 0 THEN
    RAISE EXCEPTION 'STOP: % difference(s) that the update should not make. Do not start the new version.', total;
  END IF;
END
$$;
COMMIT;
\echo 'Post-check passed: everything is still there, and only the intended things have changed.'
