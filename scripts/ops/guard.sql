-- Stops unless the database has exactly the schema that a script was written for.
--   \set expect before   the version before the 2027-01 release
--   \set expect after    the 2027-01 release
--   \set quiet_database 1   also stop while a service is connected
SELECT
  set_config('ops.expect', :'expect', false) AS _expect,
  set_config('ops.quiet', :'quiet_database', false) AS _quiet
\gset

DO $$
DECLARE
  release CONSTANT text := '20270101000000_reliability_release';
  earlier CONSTANT text[] := ARRAY[
    '20251226000000_init',
    '20251227_rename_r2_to_storage',
    '20260831000000_add_thumbnail_derivatives',
    '20260903000000_add_draft_curation',
    '20260903010000_add_explicit_draft_curation_status',
    '20260903020000_add_deviantart_auth_health',
    '20260903030000_add_stash_subscription_workflow',
    '20260904000000_add_generation',
    '20260904010000_add_automation_schedule_occurrences',
    '20260905000000_add_multi_tier_subscription_targets',
    '20260907000000_add_generation_qa'
  ];
  wanted text[] := earlier;
  applied text[];
  names text;
BEGIN
  IF to_regclass('public._prisma_migrations') IS NULL THEN
    RAISE EXCEPTION 'STOP: "%" is not a database of Isekai, or it is empty.', current_database();
  END IF;

  SELECT string_agg(migration_name, ', ') INTO names
  FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;
  IF names IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: this migration did not finish: %. Nothing was done.', names;
  END IF;

  SELECT coalesce(array_agg(DISTINCT migration_name), '{}') INTO applied
  FROM public._prisma_migrations WHERE rolled_back_at IS NULL;

  IF current_setting('ops.expect') = 'before' AND release = ANY (applied) THEN
    RAISE EXCEPTION 'STOP: this database is updated already. This is for the version before the update.';
  ELSIF current_setting('ops.expect') = 'after' THEN
    IF NOT release = ANY (applied) THEN
      RAISE EXCEPTION 'STOP: this database is not updated yet. Run the migration % first.', release;
    END IF;
    wanted := wanted || release;
  END IF;

  SELECT string_agg(name, ', ' ORDER BY name) INTO names
  FROM unnest(wanted) AS name WHERE NOT name = ANY (applied);
  IF names IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: wrong version of the schema. These migrations are missing: %', names;
  END IF;
  SELECT string_agg(name, ', ' ORDER BY name) INTO names
  FROM unnest(applied) AS name WHERE NOT name = ANY (wanted);
  IF names IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: wrong version of the schema. This script does not know: %', names;
  END IF;

  IF current_setting('ops.quiet') = '1' THEN
    SELECT string_agg(DISTINCT coalesce(nullif(application_name, ''), 'no name'), ', ') INTO names
    FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()
      AND backend_type = 'client backend';
    IF names IS NOT NULL THEN
      RAISE EXCEPTION 'STOP: something is still connected to this database (%). Stop the backend, the publisher and the media worker first.', names;
    END IF;
  END IF;
END
$$;
