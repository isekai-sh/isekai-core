-- Moves the typed times of automations and generators from one time zone to another, so that
-- everything keeps happening at the same real moment. Once, after the migration and before the
-- new publisher starts. Without apply=1 it only shows what it would do.
--
-- Times that the update made from a daily number (daily_quota is not null) are in the new time
-- zone already and stay as they are.
\set expect after
\set quiet_database 1
\ir guard.sql
\ir move-times.sql

BEGIN;
LOCK TABLE automation_schedule_rules, generation_recipes IN SHARE ROW EXCLUSIVE MODE;

CREATE SCHEMA IF NOT EXISTS isekai_ops;
CREATE TABLE IF NOT EXISTS isekai_ops.time_conversions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_zone text NOT NULL,
  to_zone text NOT NULL,
  minutes integer NOT NULL,
  changes jsonb NOT NULL,
  converted_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz
);

SELECT set_config('ops.from', :'from_zone', true) AS _from, set_config('ops.to', :'to_zone', true) AS _to
\gset

DO $$
DECLARE
  from_zone text := current_setting('ops.from');
  to_zone text := current_setting('ops.to');
  found text;
BEGIN
  SELECT format('from %s to %s on %s UTC', c.from_zone, c.to_zone, to_char(c.converted_at, 'YYYY-MM-DD HH24:MI'))
  INTO found FROM isekai_ops.time_conversions c WHERE undone_at IS NULL;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: the times were converted already, %. A second time would move them again.', found;
  END IF;

  SELECT string_agg(zone, ', ') INTO found FROM unnest(ARRAY[from_zone, to_zone]) AS zone
  WHERE NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = zone);
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: this is not a time zone: %. Use a name such as Asia/Jakarta or UTC.', found;
  END IF;
  IF now() AT TIME ZONE from_zone = now() AT TIME ZONE to_zone THEN
    RAISE EXCEPTION 'STOP: % and % show the same time. There is nothing to convert.', from_zone, to_zone;
  END IF;

  -- The old version took the zone of the account
  SELECT string_agg(DISTINCT format('%s (%s)', u.username, u.timezone), ', ') INTO found
  FROM users u
  WHERE (now() AT TIME ZONE u.timezone) <> (now() AT TIME ZONE from_zone)
    AND (EXISTS (SELECT 1 FROM automations a JOIN automation_schedule_rules r ON r.automation_id = a.id
        WHERE a.user_id = u.id AND r.type = 'fixed_time' AND r.daily_quota IS NULL)
      OR EXISTS (SELECT 1 FROM generation_recipes g WHERE g.user_id = u.id AND g.schedule_time IS NOT NULL));
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: the times of these accounts were not in %: %', from_zone, found;
  END IF;
END
$$;

CREATE TEMPORARY TABLE times ON COMMIT DROP AS
SELECT 'automation' AS kind, r.id, u.username AS account, a.name, a.enabled AND r.enabled AS is_on,
  r.time_of_day AS old_time, r.days_of_week AS old_days
FROM automation_schedule_rules r
JOIN automations a ON a.id = r.automation_id
JOIN users u ON u.id = a.user_id
WHERE r.type = 'fixed_time' AND r.daily_quota IS NULL
UNION ALL
SELECT 'generator', g.id, u.username, g.name, g.enabled AND g.trigger_mode::text LIKE 'scheduled%',
  g.schedule_time, g.days_of_week
FROM generation_recipes g JOIN users u ON u.id = g.user_id
WHERE g.schedule_time IS NOT NULL;

DO $$
DECLARE
  found text;
BEGIN
  SELECT string_agg(format('%s "%s" (%s, days %s)', kind, name, coalesce(old_time, 'no time'), coalesce(old_days::text, 'null')), '; ')
  INTO found FROM pg_temp.times
  WHERE old_time IS NULL OR old_time !~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
    OR jsonb_typeof(coalesce(old_days, 'null')) NOT IN ('null', 'array')
    OR (jsonb_typeof(old_days) = 'array' AND NOT old_days <@
      '["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]');
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: these times or days cannot be read: %', found;
  END IF;
END
$$;

SELECT (extract(epoch FROM (now() AT TIME ZONE :'to_zone') - (now() AT TIME ZONE :'from_zone')) / 60)::int
  AS minutes
\gset

ALTER TABLE pg_temp.times ADD COLUMN new_time text, ADD COLUMN new_days jsonb, ADD COLUMN days_later int;
UPDATE pg_temp.times SET
  new_time = pg_temp.move_time(old_time, :minutes),
  days_later = pg_temp.days_moved(old_time, :minutes),
  new_days = pg_temp.move_days(old_days, pg_temp.days_moved(old_time, :minutes));

UPDATE automation_schedule_rules r
SET time_of_day = t.new_time, days_of_week = t.new_days, next_run_at = NULL, next_run_timezone = NULL
FROM pg_temp.times t WHERE t.kind = 'automation' AND t.id = r.id;
UPDATE generation_recipes g
SET schedule_time = t.new_time, days_of_week = t.new_days, next_run_at = NULL, next_run_timezone = NULL
FROM pg_temp.times t WHERE t.kind = 'generator' AND t.id = g.id;

INSERT INTO isekai_ops.time_conversions (from_zone, to_zone, minutes, changes)
SELECT :'from_zone', :'to_zone', :minutes, coalesce(jsonb_agg(to_jsonb(t) ORDER BY kind, id), '[]')
FROM pg_temp.times t;

-- The next 8 days of every rule as they are stored now must be the same moments as before
CREATE TEMPORARY TABLE week ON COMMIT DROP AS
SELECT day::date AS day, trim(to_char(day, 'day')) AS name
FROM generate_series(date_trunc('day', now() AT TIME ZONE 'UTC') - interval '3 days',
  date_trunc('day', now() AT TIME ZONE 'UTC') + interval '11 days', interval '1 day') AS day;
DO $$
DECLARE
  from_zone text := current_setting('ops.from');
  to_zone text := current_setting('ops.to');
  offset_now interval := (now() AT TIME ZONE to_zone) - (now() AT TIME ZONE from_zone);
  found text;
BEGIN
  SELECT string_agg(DISTINCT format('%s "%s"', t.kind, t.name), ', ') INTO found
  FROM pg_temp.times t
  JOIN (
    SELECT 'automation' AS kind, id, time_of_day AS time, days_of_week AS days FROM automation_schedule_rules
    UNION ALL SELECT 'generator', id, schedule_time, days_of_week FROM generation_recipes
  ) s USING (kind, id)
  WHERE (
    SELECT array_agg(w.day + t.old_time::time + offset_now ORDER BY w.day) FROM pg_temp.week w
    WHERE (jsonb_typeof(coalesce(t.old_days, 'null')) = 'null' OR t.old_days = '[]' OR t.old_days ? w.name)
      AND w.day + t.old_time::time + offset_now BETWEEN (now() AT TIME ZONE to_zone) AND (now() AT TIME ZONE to_zone) + interval '8 days'
  ) IS DISTINCT FROM (
    SELECT array_agg(w.day + s.time::time ORDER BY w.day) FROM pg_temp.week w
    WHERE (jsonb_typeof(coalesce(s.days, 'null')) = 'null' OR s.days = '[]' OR s.days ? w.name)
      AND w.day + s.time::time BETWEEN (now() AT TIME ZONE to_zone) AND (now() AT TIME ZONE to_zone) + interval '8 days'
  );
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: the new times are not the same moments as the old ones for %. Nothing was changed.', found;
  END IF;
END
$$;

\echo 'Times that move from' :from_zone 'to' :to_zone
SELECT account AS "Account", name AS "Automation or generator", CASE WHEN is_on THEN 'On' ELSE 'Off' END AS "State",
  old_time AS "Old time", coalesce((SELECT string_agg(initcap(left(d, 3)), ' ') FROM jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(old_days) = 'array' THEN old_days ELSE '[]' END) d),
    CASE WHEN old_days = '[]' THEN 'never' ELSE 'every day' END) AS "Old days",
  new_time AS "New time", coalesce((SELECT string_agg(initcap(left(d, 3)), ' ') FROM jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(new_days) = 'array' THEN new_days ELSE '[]' END) d), 'every day') AS "New days",
  CASE days_later WHEN 1 THEN 'next day' WHEN -1 THEN 'day before' ELSE '' END AS "Date",
  CASE WHEN is_on THEN (
    SELECT to_char(min(w.day + new_time::time), 'Dy DD Mon HH24:MI') FROM pg_temp.week w
    WHERE w.day + new_time::time > now() AT TIME ZONE :'to_zone'
      AND (jsonb_typeof(coalesce(new_days, 'null')) = 'null' OR new_days = '[]' OR new_days ? w.name)
  ) END AS "Next run"
FROM pg_temp.times ORDER BY kind, account, name, old_time, id;
\echo 'A time that passes before the new publisher runs is skipped, not caught up.'

\echo 'Times that stay, because the update made them from a daily number:'
SELECT u.username AS "Account", a.name AS "Automation", string_agg(DISTINCT r.time_of_day, ' ' ORDER BY r.time_of_day) AS "Times"
FROM automation_schedule_rules r JOIN automations a ON a.id = r.automation_id JOIN users u ON u.id = a.user_id
WHERE r.type = 'fixed_time' AND r.daily_quota IS NOT NULL
GROUP BY u.username, a.id, a.name ORDER BY 1, 2;

SELECT
  EXISTS (
    SELECT 1 FROM generate_series(now(), now() + interval '1 year', interval '1 day') AS day
    WHERE (day AT TIME ZONE :'to_zone') - (day AT TIME ZONE :'from_zone')
      <> (now() AT TIME ZONE :'to_zone') - (now() AT TIME ZONE :'from_zone')
  ) AS clock_changes,
  EXISTS (
    SELECT 1 FROM automation_schedule_rules WHERE type = 'fixed_interval'
      -- A plain AND may look at the length of something that is no list
      AND CASE WHEN jsonb_typeof(days_of_week) = 'array' THEN jsonb_array_length(days_of_week) END BETWEEN 1 AND 6
  ) AS interval_days,
  EXISTS (SELECT 1 FROM automation_schedule_rules WHERE next_run_at IS NOT NULL) AS has_run
\gset
\if :clock_changes
  \echo 'NOTE: one of these zones changes its clocks. From then on the posts keep the new time, which is another real moment.'
\endif
\if :interval_days
  \echo 'NOTE: rules such as "every 2 hours on Monday" keep their days. Their day now starts at midnight in the new zone.'
\endif
\if :has_run
  \echo 'NOTE: the new publisher has run already. An automation that posted today at the unconverted time can post again today.'
\endif

\if :apply
  COMMIT;
  \echo 'Converted. This cannot be done a second time.'
\else
  ROLLBACK;
  \echo 'Nothing was changed. Add --apply to do it.'
\endif
