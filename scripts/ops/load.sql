-- Loads the list in the file $OPS_FIRST (or $OPS_SECOND) into the temporary table :list.
CREATE TEMPORARY TABLE loaded_lines (n bigint GENERATED ALWAYS AS IDENTITY, line text);
\if :load_second
  \copy pg_temp.loaded_lines (line) FROM PROGRAM 'cat "$OPS_SECOND"' WITH (FORMAT csv, DELIMITER E'\x01', QUOTE E'\x02', ESCAPE E'\x02')
\else
  \copy pg_temp.loaded_lines (line) FROM PROGRAM 'cat "$OPS_FIRST"' WITH (FORMAT csv, DELIMITER E'\x01', QUOTE E'\x02', ESCAPE E'\x02')
\endif

DO $$
BEGIN
  IF (SELECT line FROM pg_temp.loaded_lines ORDER BY n DESC LIMIT 1) IS DISTINCT FROM '{"kind": "end", "complete": true}'
    OR (SELECT line FROM pg_temp.loaded_lines ORDER BY n LIMIT 1) NOT LIKE '%"kind": "isekai-pre-check"%' THEN
    RAISE EXCEPTION 'STOP: this is not a complete list of pre-check. Save only its standard output, and make it again.';
  END IF;
END
$$;

SELECT line AS :"list" FROM pg_temp.loaded_lines ORDER BY n LIMIT 1
\gset
CREATE TEMPORARY TABLE :"list" AS
SELECT line::jsonb ->> 'table' AS "table", line::jsonb ->> 'id' AS "id",
  line::jsonb ->> 'hash' AS "hash", line::jsonb -> 'row' AS "row"
FROM pg_temp.loaded_lines
WHERE line::jsonb ? 'table';
CREATE UNIQUE INDEX ON :"list" ("table", "id");
ANALYZE :"list";
DROP TABLE pg_temp.loaded_lines;
