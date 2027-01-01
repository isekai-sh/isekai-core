-- Makes one SELECT per table, with a fingerprint of every row. Included by pre-check and
-- post-check, so that both look at the same things in the same way.
--   :tables   which columns: {"<table>": {"key": [...], "hashed": [...], "kept": [...]}}
--   :before and :after   what to put around each SELECT
-- A row is its key, a hash of the columns that the update must not touch, and the values of
-- those that it may change. There are too many generation runs for that: they get one hash for
-- each generator and status. Their workflow is not read, because it can be many gigabytes.
SELECT
  :'before'
  || CASE
    WHEN name = 'generation_runs' THEN format(
      'SELECT %L AS "table", recipe_id || '' '' || status AS "id", '
      'md5(string_agg(md5(jsonb_build_array(%s)::text), '''' ORDER BY id)) AS "hash", '
      'jsonb_build_object(''runs'', count(*)) AS "row" '
      'FROM public.generation_runs GROUP BY recipe_id, status',
      name, hashed
    )
    ELSE format(
      'SELECT %L AS "table", concat_ws('' '', %s) AS "id", '
      'md5(jsonb_build_array(%s)::text) AS "hash", jsonb_build_object(%s) AS "row" '
      'FROM public.%I',
      name, key, hashed, kept, name
    )
  END
  || :'after'
FROM (
  SELECT
    name,
    (SELECT string_agg(quote_ident(c), ', ' ORDER BY n)
      FROM jsonb_array_elements_text(columns -> 'key') WITH ORDINALITY AS k(c, n)) AS key,
    (SELECT string_agg(quote_ident(c), ', ' ORDER BY n)
      FROM jsonb_array_elements_text(columns -> 'hashed') WITH ORDINALITY AS k(c, n)) AS hashed,
    (SELECT coalesce(string_agg(format('%L, %I', c, c), ', ' ORDER BY n), '')
      FROM jsonb_array_elements_text(columns -> 'kept') WITH ORDINALITY AS k(c, n)) AS kept
  FROM jsonb_each(:'tables'::jsonb) AS t(name, columns)
) parts
ORDER BY name
\gexec
