-- What changed between two lists of pre-check. With strict=1 it stops at any difference.
\pset tuples_only off
\set list first
\set load_second 0
\ir load.sql
\set list second
\set load_second 1
\ir load.sql

CREATE TEMPORARY TABLE changes AS
SELECT coalesce(a."table", b."table") AS "table", coalesce(a."id", b."id") AS "id",
  CASE WHEN b."id" IS NULL THEN 'gone' WHEN a."id" IS NULL THEN 'new' ELSE 'changed' END AS "change"
FROM pg_temp.first a
FULL JOIN pg_temp.second b USING ("table", "id")
WHERE a."id" IS NULL OR b."id" IS NULL OR a."hash" <> b."hash" OR a."row" <> b."row";

\echo 'Numbers that differ:'
SELECT name AS "What", coalesce(a.value, '0')::bigint AS "First", coalesce(b.value, '0')::bigint AS "Second"
FROM jsonb_each_text(:'first'::jsonb -> 'numbers') AS a(name, value)
FULL JOIN jsonb_each_text(:'second'::jsonb -> 'numbers') AS b(name, value) USING (name)
WHERE coalesce(a.value, '0') <> coalesce(b.value, '0')
ORDER BY name;

\echo 'Rows that differ:'
SELECT "table" AS "Table", "change" AS "Change", count(*) AS "Rows", (array_agg("id" ORDER BY "id"))[1:5] AS "Such as"
FROM pg_temp.changes GROUP BY 1, 2 ORDER BY 1, 2;

SELECT set_config('ops.strict', :'strict', false) AS _strict,
  set_config('ops.same_tables', (:'first'::jsonb -> 'tables' = :'second'::jsonb -> 'tables')::text, false) AS _same
\gset
DO $$
DECLARE
  gone bigint := (SELECT count(*) FROM pg_temp.changes WHERE "change" = 'gone');
  total bigint := (SELECT count(*) FROM pg_temp.changes);
BEGIN
  IF current_setting('ops.same_tables') <> 'true' THEN
    RAISE EXCEPTION 'STOP: the two databases do not have the same tables and columns.';
  ELSIF current_setting('ops.strict') = '1' AND total > 0 THEN
    RAISE EXCEPTION 'STOP: % row(s) are not the same.', total;
  ELSIF gone > 0 THEN
    RAISE EXCEPTION 'STOP: % row(s) of the first list are gone. Find out why before you go on.', gone;
  END IF;
END
$$;
