-- From the schema of the 2027-01 release back to the one before, for the old version.
--
-- The old version knows nothing of pauses, of files that may already be live, or of sales without a
-- saved price. So this also changes the data, always towards "nothing is posted twice". Without
-- apply=1 it does everything, shows it, and takes it back.
--
-- What is lost is in docs/operations.md. What reapply.sql can put back after a second update is kept
-- in the schema isekai_ops, which neither version reads.
\set expect after
\set quiet_database 1
\ir guard.sql
\ir move-times.sql

BEGIN;
SELECT set_config('ops.zone', :'server_zone', true) AS _zone, set_config('ops.hold', :'hold_paused', true) AS _hold
\gset
CREATE TEMPORARY TABLE report ("what" text, "rows" bigint) ON COMMIT DROP;

CREATE SCHEMA IF NOT EXISTS isekai_ops;
CREATE TABLE IF NOT EXISTS isekai_ops.rollbacks (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  done_at timestamptz NOT NULL DEFAULT now(),
  reapplied_at timestamptz
);
CREATE TABLE IF NOT EXISTS isekai_ops.kept (
  rollback_id integer NOT NULL REFERENCES isekai_ops.rollbacks (id),
  "table" text NOT NULL,
  id text NOT NULL,
  "row" jsonb NOT NULL,
  PRIMARY KEY (rollback_id, "table", id)
);

DO $$
DECLARE
  zone text := current_setting('ops.zone');
  converted text;
  paused text;
BEGIN
  IF to_regclass('isekai_ops.time_conversions') IS NOT NULL THEN
    SELECT to_zone INTO converted FROM isekai_ops.time_conversions WHERE undone_at IS NULL;
  END IF;
  IF converted IS NULL AND zone = '' THEN
    RAISE EXCEPTION 'STOP: in which time zone are the times of the automations now? Add --times-in with the TZ of the new version, such as --times-in UTC.';
  ELSIF converted IS NOT NULL AND zone NOT IN ('', converted) THEN
    RAISE EXCEPTION 'STOP: the times were converted to %, not to %.', converted, zone;
  END IF;
  zone := coalesce(converted, zone);
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = zone) THEN
    RAISE EXCEPTION 'STOP: this is not a time zone: %', zone;
  END IF;
  PERFORM set_config('ops.zone', zone, true);

  SELECT string_agg(username, ', ' ORDER BY username) INTO paused FROM users WHERE posting_paused_at IS NOT NULL;
  IF paused IS NOT NULL AND current_setting('ops.hold') <> '1' THEN
    RAISE EXCEPTION 'STOP: posting is paused for %. The old version has no pause and would post at once. Resume in the app first, or add --hold-paused: their automations are switched off and their scheduled posts become drafts.', paused;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Keep what the old schema has no place for
-- ---------------------------------------------------------------------------
INSERT INTO isekai_ops.rollbacks DEFAULT VALUES RETURNING id AS rollback_id
\gset

INSERT INTO isekai_ops.kept
SELECT :rollback_id, 'deviation_files', id, jsonb_build_object(
  'publish_state', publish_state, 'publish_started_at', publish_started_at,
  'stash_item_id', stash_item_id, 'stash_outdated', stash_outdated,
  'da_deviation_id', da_deviation_id, 'da_url', da_url)
FROM deviation_files
WHERE publish_state <> 'pending' OR stash_item_id IS NOT NULL OR da_deviation_id IS NOT NULL;

INSERT INTO isekai_ops.kept
SELECT :rollback_id, 'deviations', id, jsonb_build_object(
  'trashed_from', trashed_from, 'failed_at', failed_at, 'thumbnail_key', thumbnail_key)
FROM deviations
WHERE trashed_from IS NOT NULL OR failed_at IS NOT NULL OR thumbnail_key IS NOT NULL;

INSERT INTO isekai_ops.kept
SELECT :rollback_id, 'price_presets', id, jsonb_build_object('archived_at', archived_at)
FROM price_presets WHERE archived_at IS NOT NULL;

INSERT INTO isekai_ops.kept
SELECT :rollback_id, 'storage_deletions', storage_key, to_jsonb(s) FROM storage_deletions s;

-- ---------------------------------------------------------------------------
-- Posts
-- ---------------------------------------------------------------------------

-- The old version sends a post as a whole and knows only the post's own result
CREATE TEMPORARY TABLE sent_posts ON COMMIT DROP AS
SELECT d.id, d.status, d.error_message, first_live.da_deviation_id, first_live.da_url, first_live.publish_started_at,
  CASE WHEN d.upload_mode = 'multiple' THEN f.published = f.files ELSE f.published > 0 END
    AND NOT EXISTS (SELECT 1 FROM deviations o WHERE o.deviation_id = first_live.da_deviation_id AND o.id <> d.id)
    AS is_live,
  f.uncertain > 0 AS is_uncertain
FROM deviations d
JOIN (
  SELECT deviation_id, count(*) AS files,
    count(*) FILTER (WHERE publish_state = 'published') AS published,
    count(*) FILTER (WHERE publish_state IN ('started', 'unknown')) AS uncertain
  FROM deviation_files GROUP BY deviation_id
) f ON f.deviation_id = d.id
LEFT JOIN LATERAL (
  SELECT * FROM deviation_files
  WHERE deviation_id = d.id AND publish_state = 'published'
  ORDER BY sort_order, created_at, id LIMIT 1
) first_live ON true
WHERE d.status IN ('draft', 'scheduled', 'uploading', 'publishing', 'failed')
  AND f.published + f.uncertain > 0;

-- Live, and only the post itself was not saved yet
WITH done AS (
  UPDATE deviations d
  SET status = 'published', deviation_id = coalesce(d.deviation_id, p.da_deviation_id),
    deviation_url = coalesce(d.deviation_url, p.da_url),
    published_at = coalesce(d.published_at, p.publish_started_at, now() AT TIME ZONE 'UTC'),
    error_message = NULL, post_count_incremented = true
  FROM pg_temp.sent_posts p WHERE p.id = d.id AND p.is_live
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'posts that are live already, now Published', count(*) FROM done;

-- Partly live, or perhaps. As drafts or with a time, the old version would send them again.
WITH stopped AS (
  UPDATE deviations d
  SET status = 'failed', scheduled_at = NULL, actual_publish_at = NULL, jitter_seconds = 0,
    error_message = CASE
      WHEN d.error_message ILIKE '%already be live%' THEN d.error_message
      WHEN p.is_uncertain THEN 'This post may already be live on DeviantArt. Look there before you publish it again.'
      ELSE 'Some images of this post are already on DeviantArt. Publishing it again sends them a second time.'
    END
  FROM pg_temp.sent_posts p WHERE p.id = d.id AND NOT p.is_live
  RETURNING p.status
)
INSERT INTO pg_temp.report
SELECT 'posts that may be live or partly are, now Failed', count(*) FROM stopped WHERE status <> 'failed';

-- Nothing of these was sent. The old version only picks up scheduled ones by itself.
WITH waiting AS (
  UPDATE deviations
  SET status = 'scheduled', retry_count = 0,
    actual_publish_at = coalesce(actual_publish_at, scheduled_at, now() AT TIME ZONE 'UTC')
  WHERE status IN ('scheduled', 'uploading', 'publishing')
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'posts that stay scheduled', count(*) FROM waiting;

-- It would publish the private copy as it is: with the text from before an edit, or the same copy
-- for each file. Without the id it uploads again.
UPDATE deviations d SET stash_item_id = NULL
WHERE d.status = 'scheduled' AND d.stash_item_id IS NOT NULL AND (
  EXISTS (SELECT 1 FROM deviation_files f WHERE f.deviation_id = d.id AND f.stash_outdated)
  OR (d.upload_mode = 'multiple'
    AND (SELECT count(*) FROM deviation_files f WHERE f.deviation_id = d.id) > 1)
);

UPDATE deviations SET execution_lock_id = NULL, execution_locked_at = NULL
WHERE execution_lock_id IS NOT NULL OR execution_locked_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Accounts with a pause (only with hold_paused=1)
-- ---------------------------------------------------------------------------
WITH held AS (
  UPDATE deviations d
  SET status = 'draft', stash_only = false, scheduled_at = NULL, actual_publish_at = NULL, jitter_seconds = 0,
    error_message = 'Posting was paused. This post was planned for '
      || to_char(d.actual_publish_at, 'YYYY-MM-DD HH24:MI') || ' UTC.'
  FROM users u
  WHERE u.id = d.user_id AND u.posting_paused_at IS NOT NULL AND d.status = 'scheduled'
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'scheduled posts of paused accounts, now drafts', count(*) FROM held;
WITH held AS (
  UPDATE automations a SET enabled = false
  FROM users u WHERE u.id = a.user_id AND u.posting_paused_at IS NOT NULL AND a.enabled
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'automations of paused accounts, now Off', count(*) FROM held;

-- The private copy for subscribers was not made, and no job of these posts makes it now
UPDATE subscription_queue q
SET status = 'failed', completed_at = now() AT TIME ZONE 'UTC', error_message = coalesce(d.error_message, 'The upload was stopped.')
FROM deviations d
WHERE d.id = q.deviation_id AND q.status = 'pending' AND d.stash_item_id IS NULL AND d.status <> 'scheduled';

-- ---------------------------------------------------------------------------
-- Automations
-- ---------------------------------------------------------------------------

-- The old version reads the times in the zone of the account
CREATE TEMPORARY TABLE times ON COMMIT DROP AS
SELECT t.*, pg_temp.move_time(t.old_time, t.minutes) AS new_time,
  pg_temp.move_days(t.old_days, pg_temp.days_moved(t.old_time, t.minutes)) AS new_days
FROM (
  SELECT x.*, (extract(epoch FROM (now() AT TIME ZONE u.timezone)
    - (now() AT TIME ZONE current_setting('ops.zone'))) / 60)::int AS minutes, u.username AS account
  FROM (
    SELECT 'automation' AS kind, r.id, a.user_id, a.name, r.time_of_day AS old_time, r.days_of_week AS old_days
    FROM automation_schedule_rules r JOIN automations a ON a.id = r.automation_id
    WHERE r.type = 'fixed_time' AND r.time_of_day ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
    UNION ALL
    SELECT 'generator', id, user_id, name, schedule_time, days_of_week FROM generation_recipes
    WHERE schedule_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
  ) x JOIN users u ON u.id = x.user_id
) t;
-- It looks every 5 minutes and forgets a time at midnight, so it would never run these
UPDATE pg_temp.times SET new_time = '23:55' WHERE new_time > '23:55';

UPDATE automation_schedule_rules r SET time_of_day = t.new_time, days_of_week = t.new_days
FROM pg_temp.times t WHERE t.kind = 'automation' AND t.id = r.id;
UPDATE generation_recipes g SET schedule_time = t.new_time, days_of_week = t.new_days
FROM pg_temp.times t WHERE t.kind = 'generator' AND t.id = g.id;
INSERT INTO pg_temp.report
SELECT 'times moved back to the zone of the account', count(*) FROM pg_temp.times WHERE minutes <> 0;

-- No weekday means every day now. It meant never.
UPDATE automation_schedule_rules SET days_of_week = NULL WHERE days_of_week = '[]'::jsonb;
-- Only the time zone script reads the number, and every time is in the old zone again
UPDATE automation_schedule_rules SET daily_quota = NULL WHERE daily_quota IS NOT NULL;

-- It finds the last run of an interval by the type in the log. Without one it posts at once.
UPDATE automation_execution_logs l SET triggered_by_rule_type = r.type
FROM automation_schedule_rules r
WHERE r.id = l.rule_id AND l.triggered_by_rule_type IS NULL;

UPDATE automations SET subscription_dry_run = true
WHERE kind = 'subscription' AND NOT enabled AND notice LIKE '%only practised%';
UPDATE automations SET is_executing = false, last_execution_lock = NULL
WHERE is_executing OR last_execution_lock IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Sales
-- ---------------------------------------------------------------------------

-- Every sale needs a saved price in its currency. The sale keeps its own amount.
CREATE TEMPORARY TABLE sales_to_link ON COMMIT DROP AS
SELECT s.id, s.user_id, s.currency, s.price, md5('typed price ' || s.user_id || ' ' || s.currency)::uuid::text AS preset_id
FROM sale_queue s LEFT JOIN price_presets p ON p.id = s.price_preset_id
WHERE p.id IS NULL OR p.currency <> s.currency;
INSERT INTO price_presets (id, user_id, name, price, currency, description)
SELECT preset_id, user_id, 'Typed price (' || currency || ')', min(price), currency,
  'For sales whose price was typed. Each keeps its own price.'
FROM pg_temp.sales_to_link GROUP BY preset_id, user_id, currency
ON CONFLICT (id) DO NOTHING;
UPDATE sale_queue s SET price_preset_id = l.preset_id FROM pg_temp.sales_to_link l WHERE l.id = s.id;
INSERT INTO pg_temp.report SELECT 'sales that got a saved price', count(*) FROM pg_temp.sales_to_link;

-- It never takes one of these again. Setting the same price twice does no harm.
UPDATE sale_queue SET status = 'pending', processing_by = NULL, locked_at = NULL WHERE status = 'processing';

-- ---------------------------------------------------------------------------
-- Generators
-- ---------------------------------------------------------------------------

-- It has no pause, and would fill the history with failures again
WITH stopped AS (
  UPDATE generation_recipes SET enabled = false WHERE paused_at IS NOT NULL AND enabled RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'paused generators, now Off', count(*) FROM stopped;
UPDATE generation_recipes SET is_evaluating = false WHERE is_evaluating;

-- Only the runs that can still need it get their workflow back, or the table grows to what it was
ALTER TABLE generation_runs
  DROP CONSTRAINT generation_runs_user_id_workflow_hash_fkey,
  ADD COLUMN workflow jsonb NOT NULL DEFAULT '{}';
WITH filled AS (
  UPDATE generation_runs r SET workflow = w.workflow
  FROM generation_workflows w
  WHERE w.user_id = r.user_id AND w.workflow_hash = r.workflow_hash
    AND r.status IN ('queued', 'submitted', 'completed')
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'generation runs that got their workflow back', count(*) FROM filled;
ALTER TABLE generation_runs ALTER COLUMN workflow DROP DEFAULT;

-- ---------------------------------------------------------------------------
-- The schema, in the reverse order of the migration
-- ---------------------------------------------------------------------------
INSERT INTO pg_temp.report
SELECT 'LOST: agent keys', count(*) FROM agent_keys
UNION ALL SELECT 'LOST: requests of agents', count(*) FROM agent_requests
UNION ALL SELECT 'LOST: log entries of agents', count(*) FROM agent_activity
UNION ALL SELECT 'KEPT ASIDE: stored images that are not deleted until a second update', count(*) FROM storage_deletions;

-- Checks of foreign keys that wait for the end would block the changes below
SET CONSTRAINTS ALL IMMEDIATE;

-- Every index the migration added to a table that stays, or a second update fails on it
DROP INDEX deviations_user_id_status_created_at_idx,
  deviations_user_id_status_actual_publish_at_idx, deviations_user_id_status_published_at_idx,
  deviation_files_deviation_id_idx, subscription_queue_deviation_id_idx,
  generation_runs_user_id_workflow_hash_idx;
ALTER TABLE deviations
  DROP COLUMN automation_run_id, DROP COLUMN upload_batch_id, DROP COLUMN thumbnail_key,
  DROP COLUMN scheduled_by_agent_key_id, DROP COLUMN trashed_from, DROP COLUMN failed_at;
ALTER TABLE users
  DROP COLUMN posting_paused_at, DROP COLUMN posting_paused_until, DROP COLUMN helper_last_seen_at;
ALTER TABLE automations
  DROP COLUMN notice, DROP COLUMN run_now_posts, DROP COLUMN run_now_log_id,
  ALTER COLUMN subscription_dry_run SET DEFAULT true;
ALTER TABLE automation_execution_logs
  DROP COLUMN planned_for, DROP COLUMN planned_until, DROP COLUMN missed_count, DROP COLUMN requested_count,
  DROP COLUMN outcome, DROP COLUMN reason_code, DROP COLUMN is_manual, DROP COLUMN rule_id;
ALTER TABLE automation_schedule_occurrences DROP COLUMN timezone;
ALTER TABLE automation_schedule_rules DROP COLUMN next_run_at, DROP COLUMN next_run_timezone;
ALTER TABLE sale_queue DROP COLUMN currency, ALTER COLUMN price_preset_id SET NOT NULL;
ALTER TABLE deviation_files
  DROP COLUMN stash_item_id, DROP COLUMN stash_outdated, DROP COLUMN da_deviation_id,
  DROP COLUMN da_url, DROP COLUMN publish_state, DROP COLUMN publish_started_at;
ALTER TABLE price_presets DROP COLUMN archived_at;
ALTER TABLE comfy_connections DROP COLUMN last_ok_at, DROP COLUMN unreachable_since, DROP COLUMN last_error;
ALTER TABLE generation_recipes
  DROP COLUMN paused_at, DROP COLUMN pause_reason, DROP COLUMN consecutive_failures,
  DROP COLUMN next_attempt_at, DROP COLUMN next_run_at, DROP COLUMN next_run_timezone;
ALTER TABLE generation_runs DROP COLUMN attempt;
DROP TABLE agent_activity_accounts, agent_activity, agent_requests, agent_key_accounts, agent_keys,
  generation_workflows, storage_deletions;
DROP TYPE "AutomationRunOutcome", "AutomationRunReason", "AgentPermission", "AgentRequestKind",
  "AgentRequestState", "AgentCallResult", "FilePublishState";

-- So that the old version and a second update both find the migrations they expect
DELETE FROM _prisma_migrations WHERE migration_name = '20270101000000_reliability_release';
SELECT to_regclass('isekai_ops.time_conversions') IS NOT NULL AS was_converted
\gset
\if :was_converted
  UPDATE isekai_ops.time_conversions SET undone_at = now() WHERE undone_at IS NULL;
\endif

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------
\echo 'What the rollback does:'
SELECT "what" AS "What", "rows" AS "Number" FROM pg_temp.report WHERE "rows" > 0 ORDER BY "what";
\echo 'Times of automations and generators:'
SELECT account AS "Account", name AS "Automation or generator", old_time AS "Time now", new_time AS "Time in the old version",
  CASE WHEN jsonb_typeof(new_days) = 'array' AND new_days <> '[]' THEN new_days::text ELSE 'every day' END AS "Days"
FROM pg_temp.times ORDER BY kind, account, name, old_time, id;

\if :apply
  COMMIT;
  \echo 'Rolled back. Before the old version starts, clear the waiting jobs: scripts/ops/clear-jobs.sh'
\else
  ROLLBACK;
  \echo 'Nothing was changed. Add --apply to do it.'
\endif
