-- What is in the database before the update. Only reads.
--
-- Standard output: one JSON object per line. The first has the numbers and what needs a look,
-- then comes one line per row, and the last one says how many there were. post-check and compare
-- read it. Standard error: the same numbers for people.
\set expect before
\set quiet_database 0
\ir guard.sql

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

-- The columns that the update may change. Everything else must stay as it is.
SELECT jsonb_object_agg(name, jsonb_build_object('key', key, 'hashed', hashed, 'kept', kept)) AS tables
FROM (
  SELECT
    c.table_name AS name,
    jsonb_agg(c.column_name ORDER BY c.ordinal_position) FILTER (WHERE k.position IS NOT NULL) AS key,
    coalesce(
      jsonb_agg(c.column_name ORDER BY c.ordinal_position)
        FILTER (WHERE m.columns IS NULL OR NOT c.column_name = ANY (m.columns)),
      '[]'
    ) AS hashed,
    coalesce(
      jsonb_agg(c.column_name ORDER BY c.ordinal_position)
        FILTER (WHERE c.column_name = ANY (m.columns)),
      '[]'
    ) AS kept
  FROM information_schema.columns c
  JOIN information_schema.tables t USING (table_schema, table_name)
  LEFT JOIN (VALUES
    ('deviations', ARRAY['status', 'scheduled_at', 'actual_publish_at', 'jitter_seconds',
      'execution_lock_id', 'execution_locked_at', 'error_message', 'retry_count']),
    ('automations', ARRAY['enabled', 'kind', 'subscription_dry_run']),
    ('automation_schedule_rules', ARRAY['automation_id', 'type', 'daily_quota', 'days_of_week',
      'priority', 'enabled']),
    ('automation_default_values', ARRAY['field_name', 'value', 'apply_if_empty'])
  ) AS m(name, columns) ON m.name = c.table_name
  LEFT JOIN LATERAL (
    SELECT array_position(i.indkey::smallint[], a.attnum) AS position
    FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attname = c.column_name
    WHERE i.indrelid = format('public.%I', c.table_name)::regclass
      AND i.indisprimary AND a.attnum = ANY (i.indkey::smallint[])
  ) k ON true
  WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
    -- Logins come and go, and the migrations are checked by name
    AND c.table_name NOT IN ('_prisma_migrations', 'session')
    AND NOT (c.table_name = 'generation_runs' AND c.column_name = 'workflow')
  GROUP BY c.table_name
) listed
\gset

-- Posts that were sent to DeviantArt, perhaps, without an answer that was saved. The update marks
-- them as "may already be live". The same rule as in the migration.
SELECT
  coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id, 'account', u.username, 'title', d.title, 'status', d.status
  ) ORDER BY u.username, d.created_at, d.id), '[]') AS may_be_live
FROM deviations d
JOIN users u ON u.id = d.user_id
WHERE d.stash_item_id IS NOT NULL AND d.deviation_id IS NULL AND NOT d.stash_only
  AND d.status IN ('draft', 'scheduled', 'uploading', 'publishing', 'failed', 'trashed')
  AND (d.stashed_at IS NULL OR d.last_retry_at > d.stashed_at
    OR (d.status = 'draft' AND d.scheduled_at IS NOT NULL))
  AND EXISTS (SELECT 1 FROM deviation_files f WHERE f.deviation_id = d.id)
\gset

SELECT
  jsonb_object_agg(name, count ORDER BY name) AS numbers
FROM (
  SELECT 'posts: ' || status AS name, count(*) FROM deviations GROUP BY status
  UNION ALL SELECT 'posts', count(*) FROM deviations
  UNION ALL SELECT 'post files', count(*) FROM deviation_files
  UNION ALL SELECT 'drafts with a date', count(*) FROM deviations
    WHERE status = 'draft' AND scheduled_at IS NOT NULL
  UNION ALL SELECT 'drafts with a date and an error', count(*) FROM deviations
    WHERE status = 'draft' AND scheduled_at IS NOT NULL AND btrim(coalesce(error_message, '')) <> ''
  UNION ALL SELECT 'drafts with a date and a Sta.sh id', count(*) FROM deviations
    WHERE status = 'draft' AND scheduled_at IS NOT NULL AND stash_item_id IS NOT NULL
  UNION ALL SELECT 'posts that may already be live', jsonb_array_length(:'may_be_live'::jsonb)
  UNION ALL SELECT 'scheduled posts without a time to publish', count(*) FROM deviations
    WHERE status = 'scheduled' AND actual_publish_at IS NULL
  UNION ALL SELECT 'automations: ' || CASE WHEN enabled THEN 'on' ELSE 'off' END, count(*)
    FROM automations GROUP BY enabled
  UNION ALL SELECT 'automations for subscribers that only practise, on', count(*) FROM automations
    WHERE enabled AND kind = 'subscription' AND subscription_dry_run
  UNION ALL SELECT 'automation rules: ' || type, count(*) FROM automation_schedule_rules GROUP BY type
  UNION ALL SELECT 'automation rules', count(*) FROM automation_schedule_rules
  UNION ALL SELECT 'subscriber jobs: ' || status, count(*) FROM subscription_queue GROUP BY status
  UNION ALL SELECT 'sales: ' || status, count(*) FROM sale_queue GROUP BY status
  UNION ALL SELECT 'saved prices', count(*) FROM price_presets
  UNION ALL SELECT 'saved prices with a range', count(*) FROM price_presets
    WHERE min_price IS NOT NULL AND max_price IS NOT NULL
  UNION ALL SELECT 'generators: ' || CASE WHEN enabled THEN 'on' ELSE 'off' END, count(*)
    FROM generation_recipes GROUP BY enabled
  UNION ALL SELECT 'generation runs: ' || status, count(*) FROM generation_runs GROUP BY status
  UNION ALL SELECT 'generation runs', count(*) FROM generation_runs
  UNION ALL SELECT 'accounts', count(*) FROM users
) counted
\gset

SELECT jsonb_build_object(
  'dated_drafts', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', d.id, 'error', btrim(coalesce(d.error_message, '')) <> '',
      'stash', d.stash_item_id IS NOT NULL) ORDER BY d.id), '[]')
    FROM deviations d WHERE d.status = 'draft' AND d.scheduled_at IS NOT NULL
  ),
  'may_be_live', :'may_be_live'::jsonb,
  'sending', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', d.id, 'account', u.username, 'title', d.title, 'status', d.status) ORDER BY d.id), '[]')
    FROM deviations d JOIN users u ON u.id = d.user_id
    WHERE d.status IN ('uploading', 'publishing')
      OR (d.status = 'scheduled' AND d.execution_lock_id IS NOT NULL)
  ),
  'jobs_in_progress', (
    SELECT coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.kind, j.id), '[]')
    FROM (
      SELECT 'subscriber' AS kind, id, status::text, locked_at FROM subscription_queue
      WHERE status IN ('pending', 'processing')
      UNION ALL
      SELECT 'sale', id, status::text, locked_at FROM sale_queue
      WHERE status IN ('pending', 'processing')
    ) j
  ),
  'unfinished_runs', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status,
      'generator', g.name, 'created_at', r.created_at) ORDER BY r.created_at, r.id), '[]')
    FROM generation_runs r JOIN generation_recipes g ON g.id = r.recipe_id
    WHERE r.status IN ('queued', 'submitted')
  ),
  'generators', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'account', u.username, 'name', g.name,
      'on', g.enabled, 'starts', g.trigger_mode, 'time', g.schedule_time) ORDER BY u.username, g.name), '[]')
    FROM generation_recipes g JOIN users u ON u.id = g.user_id
  ),
  'range_prices', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'account', u.username, 'name', p.name,
      'from', p.min_price, 'to', p.max_price, 'currency', p.currency) ORDER BY u.username, p.name), '[]')
    FROM price_presets p JOIN users u ON u.id = p.user_id
    WHERE p.min_price IS NOT NULL AND p.max_price IS NOT NULL
  ),
  'time_zones', (
    SELECT coalesce(jsonb_object_agg(timezone, n), '{}')
    FROM (SELECT timezone, count(*) AS n FROM users GROUP BY timezone) z
  ),
  -- The old version never ran a rule with an empty list of weekdays. The new one runs it every day.
  'rules_that_never_ran', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'account', u.username,
      'automation', a.name, 'on', a.enabled AND r.enabled) ORDER BY u.username, a.name, r.id), '[]')
    FROM automation_schedule_rules r
    JOIN automations a ON a.id = r.automation_id JOIN users u ON u.id = a.user_id
    WHERE r.days_of_week = '[]'::jsonb
  ),
  -- The update removes these, and nothing takes their place
  'rules_without_number', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'account', u.username,
      'automation', a.name) ORDER BY u.username, a.name, r.id), '[]')
    FROM automation_schedule_rules r
    JOIN automations a ON a.id = r.automation_id JOIN users u ON u.id = a.user_id
    WHERE r.type = 'daily_quota' AND coalesce(r.daily_quota, 0) < 1
  )
) AS details,
(SELECT count(*) FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()
    AND backend_type = 'client backend') AS connected,
pg_database_size(current_database()) AS database_size,
pg_total_relation_size('generation_runs') AS runs_size,
pg_size_pretty(pg_database_size(current_database())) AS database_text,
pg_size_pretty(pg_total_relation_size('generation_runs')) AS runs_text
\gset

SELECT jsonb_build_object(
  'kind', 'isekai-pre-check', 'format', 1, 'taken_at', now(), 'connected', :connected,
  'database_size', :database_size, 'generation_runs_size', :runs_size,
  'migrations', (SELECT jsonb_agg(DISTINCT migration_name) FROM _prisma_migrations
    WHERE rolled_back_at IS NULL),
  'numbers', :'numbers'::jsonb, 'details', :'details'::jsonb, 'tables', :'tables'::jsonb
);

\set before 'SELECT to_jsonb(r) FROM ('
\set after ') r ORDER BY r."id"'
\ir rows.sql

-- The workflows that the runs use, of which the update keeps one each
SELECT jsonb_build_object('table', 'workflows in use', 'id', user_id || ' ' || workflow_hash,
  'hash', '', 'row', '{}'::jsonb)
FROM (SELECT DISTINCT user_id, workflow_hash FROM generation_runs) w
ORDER BY user_id, workflow_hash;

-- Shows that nothing was cut off
SELECT jsonb_build_object('kind', 'end', 'complete', true);

-- ---------------------------------------------------------------------------
-- For people
-- ---------------------------------------------------------------------------
\pset tuples_only off
\pset format aligned

\warn '== Before the update =='
\warn 'Database' :database_text ', of which generation runs' :runs_text
SELECT name AS "What", value::text::bigint AS "Number"
FROM jsonb_each(:'numbers'::jsonb) AS n(name, value) ORDER BY name COLLATE "C"
\g |cat >&2

SELECT
  :connected > 0 AS show_connected,
  :'details'::jsonb -> 'sending' <> '[]' AS show_sending,
  :'details'::jsonb -> 'may_be_live' <> '[]' AS show_live,
  :'details'::jsonb -> 'jobs_in_progress' @> '[{"status": "processing"}]' AS show_jobs,
  :'details'::jsonb -> 'unfinished_runs' <> '[]' AS show_runs,
  :'details'::jsonb -> 'generators' <> '[]' AS show_generators,
  :'details'::jsonb -> 'range_prices' <> '[]' AS show_prices,
  :'details'::jsonb -> 'rules_that_never_ran' <> '[]' AS show_never,
  :'details'::jsonb -> 'rules_without_number' <> '[]' AS show_empty
\gset

\if :show_connected
  \warn 'LOOK:' :connected 'other connection(s) to this database. For the last check before the update, stop the services first.'
\endif
\if :show_sending
  \warn 'LOOK: these posts are being sent, or were when a service stopped:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'sending')
    AS x(account text, title text, status text, id text)
  \g |cat >&2
\endif
\if :show_live
  \warn 'LOOK: these posts may already be live on DeviantArt. After the update they ask for an answer:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'may_be_live')
    AS x(account text, title text, status text, id text)
  \g |cat >&2
\endif
\if :show_jobs
  \warn 'LOOK: the browser helper is working on these jobs, or was when it stopped:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'jobs_in_progress')
    AS x(kind text, status text, locked_at text, id text) WHERE status = 'processing'
  \g |cat >&2
\endif
\if :show_never
  \warn 'LOOK: these rules have no weekday and never ran. After the update they run every day. Switch them off if they should not:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'rules_that_never_ran')
    AS x(account text, automation text, "on" boolean, id text)
  \g |cat >&2
\endif
\if :show_empty
  \warn 'LOOK: these daily rules have no number. The update removes them:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'rules_without_number')
    AS x(account text, automation text, id text)
  \g |cat >&2
\endif
\if :show_prices
  \warn 'Saved prices with a range. Each sale gets a random price in it:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'range_prices')
    AS x(account text, name text, "from" int, "to" int, currency text, id text)
  \g |cat >&2
\endif
\if :show_generators
  \warn 'Generators:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'generators')
    AS x(account text, name text, "on" boolean, starts text, time text, id text)
  \g |cat >&2
\endif
\if :show_runs
  \warn 'Unfinished generation runs:'
  SELECT x.* FROM jsonb_to_recordset(:'details'::jsonb -> 'unfinished_runs')
    AS x(generator text, status text, created_at text, id text)
  \g |cat >&2
\endif
\warn 'Time zones of the accounts, which the old version uses for the times of their automations:' 
SELECT key AS "Time zone", value AS "Accounts" FROM jsonb_each_text(:'details'::jsonb -> 'time_zones')
\g |cat >&2
COMMIT;
\warn 'Pre-check done. Nothing was changed.'
