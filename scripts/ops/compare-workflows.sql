-- The update keeps one workflow per account and hash. Is it really the same one in every run?
\set expect before
\set quiet_database 0
\ir guard.sql

BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT user_id, workflow_hash, count(*) AS runs, count(DISTINCT md5(workflow::text)) AS different
FROM generation_runs
GROUP BY user_id, workflow_hash
ORDER BY different DESC, runs DESC;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM generation_runs
    GROUP BY user_id, workflow_hash HAVING count(DISTINCT md5(workflow::text)) > 1
  ) THEN
    RAISE EXCEPTION 'STOP: some runs share a hash but not the workflow. The update would keep only one of them.';
  END IF;
END
$$;
COMMIT;
\echo 'Each hash stands for one workflow.'
