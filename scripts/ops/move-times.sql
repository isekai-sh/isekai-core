-- Temporary functions that move a clock time and its weekdays by a number of minutes.
CREATE FUNCTION pg_temp.move_time(clock_time text, minutes int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT to_char(make_interval(mins => ((total % 1440) + 1440) % 1440), 'HH24:MI')
  FROM (SELECT split_part(clock_time, ':', 1)::int * 60 + split_part(clock_time, ':', 2)::int + minutes AS total) t
$$;

-- -1 for the day before, 1 for the next day
CREATE FUNCTION pg_temp.days_moved(clock_time text, minutes int) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT floor((split_part(clock_time, ':', 1)::int * 60 + split_part(clock_time, ':', 2)::int + minutes) / 1440.0)::int
$$;

-- Null and an empty list mean every day, and so stay as they are
CREATE FUNCTION pg_temp.move_days(days jsonb, moved int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(days) = 'array' AND jsonb_array_length(days) > 0 THEN (
      SELECT jsonb_agg(names[(array_position(names, day) - 1 + moved + 7) % 7 + 1] ORDER BY n)
      FROM jsonb_array_elements_text(days) WITH ORDINALITY AS d(day, n),
        (SELECT ARRAY['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] AS names) week
    )
    ELSE days
  END
$$;
