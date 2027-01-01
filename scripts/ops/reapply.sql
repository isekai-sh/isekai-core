-- After a rollback and a second update: puts back what the old version had no place for, above all
-- which files are on DeviantArt already, so that a retry does not send them again. Run it after
-- post-check and before the new publisher starts.
\set expect after
\set quiet_database 1
\ir guard.sql

BEGIN;
DO $$
BEGIN
  IF to_regclass('isekai_ops.rollbacks') IS NULL
    OR NOT EXISTS (SELECT 1 FROM isekai_ops.rollbacks WHERE reapplied_at IS NULL) THEN
    RAISE EXCEPTION 'STOP: there is nothing to put back. No rollback was done, or this was done already.';
  END IF;
END
$$;
CREATE TEMPORARY TABLE report ("what" text, "rows" bigint) ON COMMIT DROP;
-- The newest word about each row, if there were several rollbacks
CREATE TEMPORARY TABLE kept ON COMMIT DROP AS
SELECT DISTINCT ON ("table", id) "table", id, "row" FROM isekai_ops.kept
WHERE rollback_id IN (SELECT id FROM isekai_ops.rollbacks WHERE reapplied_at IS NULL)
ORDER BY "table", id, rollback_id DESC;

-- A post that the old version has published since is settled. For the others the migration can only
-- guess from the post; what was known about the file wins, unless nothing was known.
WITH restored AS (
  UPDATE deviation_files f
  SET
    publish_state = CASE WHEN k."row" ->> 'publish_state' = 'started' THEN 'unknown'
      WHEN k."row" ->> 'publish_state' = 'pending' THEN f.publish_state::text
      ELSE k."row" ->> 'publish_state' END::"FilePublishState",
    publish_started_at = (k."row" ->> 'publish_started_at')::timestamp,
    da_deviation_id = coalesce(f.da_deviation_id, k."row" ->> 'da_deviation_id'),
    da_url = coalesce(f.da_url, k."row" ->> 'da_url'),
    stash_item_id = coalesce(f.stash_item_id, k."row" ->> 'stash_item_id'),
    stash_outdated = (k."row" ->> 'stash_outdated')::boolean
      AND coalesce(f.stash_item_id, k."row" ->> 'stash_item_id') = k."row" ->> 'stash_item_id'
  FROM pg_temp.kept k, deviations d
  WHERE k."table" = 'deviation_files' AND k.id = f.id AND d.id = f.deviation_id
    AND d.status <> 'published'
    AND NOT EXISTS (SELECT 1 FROM deviation_files o
      WHERE o.da_deviation_id = k."row" ->> 'da_deviation_id' AND o.id <> f.id)
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'files with what is known about them', count(*) FROM restored;

-- As drafts nobody would see that they need an answer
WITH waiting AS (
  UPDATE deviations d
  SET status = 'failed', scheduled_at = NULL, actual_publish_at = NULL, jitter_seconds = 0,
    failed_at = now() AT TIME ZONE 'UTC',
    error_message = coalesce(nullif(btrim(d.error_message), ''), 'This post may already be live on DeviantArt.')
  WHERE d.status = 'draft' AND EXISTS (
    SELECT 1 FROM deviation_files f WHERE f.deviation_id = d.id AND f.publish_state IN ('unknown', 'published'))
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'drafts that may be live, now Failed', count(*) FROM waiting;

UPDATE deviations d
SET thumbnail_key = coalesce(d.thumbnail_key, k."row" ->> 'thumbnail_key'),
  trashed_from = CASE WHEN d.status = 'trashed'
    THEN coalesce(d.trashed_from, (k."row" ->> 'trashed_from')::"DeviationStatus") END,
  failed_at = CASE WHEN d.status = 'failed'
    THEN coalesce((k."row" ->> 'failed_at')::timestamp, d.failed_at) END
FROM pg_temp.kept k WHERE k."table" = 'deviations' AND k.id = d.id;

WITH archived AS (
  UPDATE price_presets p SET archived_at = (k."row" ->> 'archived_at')::timestamp
  FROM pg_temp.kept k WHERE k."table" = 'price_presets' AND k.id = p.id
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'saved prices that were put away', count(*) FROM archived;

-- Not the ones that something uses now
WITH queued AS (
  INSERT INTO storage_deletions (id, storage_key)
  SELECT k."row" ->> 'id', k.id FROM pg_temp.kept k
  WHERE k."table" = 'storage_deletions'
    AND NOT EXISTS (SELECT 1 FROM deviation_files f WHERE f.storage_key = k.id)
    AND NOT EXISTS (SELECT 1 FROM deviation_file_variants v WHERE v.storage_key = k.id)
    AND NOT EXISTS (SELECT 1 FROM deviations d WHERE d.thumbnail_key = k.id)
  ON CONFLICT (storage_key) DO NOTHING
  RETURNING 1
)
INSERT INTO pg_temp.report SELECT 'stored images to delete', count(*) FROM queued;

UPDATE isekai_ops.rollbacks SET reapplied_at = now() WHERE reapplied_at IS NULL;
\echo 'Put back:'
SELECT "what" AS "What", "rows" AS "Number" FROM pg_temp.report ORDER BY "what";
\if :apply
  COMMIT;
  \echo 'Done. This cannot be done a second time.'
\else
  ROLLBACK;
  \echo 'Nothing was changed. Add --apply to do it.'
\endif
