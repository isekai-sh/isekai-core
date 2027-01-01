-- Shows the unfinished generation runs. With ids it cancels exactly those, or none.
\set expect after
\set quiet_database 1
\ir guard.sql

BEGIN;
SELECT set_config('ops.ids', :'ids', true) AS _ids, :'ids' <> '' AS has_ids
\gset
\echo 'Unfinished generation runs:'
SELECT r.id AS "Id", r.status AS "Status", u.username AS "Account", g.name AS "Generator", r.created_at AS "Created (UTC)"
FROM generation_runs r
JOIN generation_recipes g ON g.id = r.recipe_id
JOIN users u ON u.id = r.user_id
WHERE r.status IN ('queued', 'submitted')
ORDER BY r.created_at, r.id;

\if :has_ids
  DO $$
  DECLARE
    wanted text[] := (SELECT array_agg(DISTINCT id) FROM unnest(string_to_array(current_setting('ops.ids'), ',')) AS id);
    cancelled int;
  BEGIN
    UPDATE generation_runs
    SET status = 'cancelled', completed_at = now() AT TIME ZONE 'UTC', updated_at = now() AT TIME ZONE 'UTC',
      error_message = 'Cancelled during the update'
    WHERE id = ANY (wanted) AND status IN ('queued', 'submitted');
    GET DIAGNOSTICS cancelled = ROW_COUNT;
    IF cancelled <> cardinality(wanted) THEN
      RAISE EXCEPTION 'STOP: only % of these % runs are unfinished. None was cancelled.', cancelled, cardinality(wanted);
    END IF;
  END
  $$;
  SELECT count(*) AS left_over FROM generation_runs WHERE status IN ('queued', 'submitted')
  \gset
  COMMIT;
  \echo 'Cancelled. Still unfinished:' :left_over
\else
  ROLLBACK;
  \echo 'Nothing was changed. Name the ids to cancel: cancel-runs <id> ...'
\endif
