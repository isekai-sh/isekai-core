-- One of everything in the schema before the 2027-01 release. Made-up data.
-- :runs is how many failed generation runs to add.
INSERT INTO users (id, deviantart_id, username, access_token, refresh_token, token_expires_at, refresh_token_expires_at) VALUES
  ('u1', 'da1', 'mira', 'SECRET-access-1', 'SECRET-refresh-1', '2027-02-01', '2027-03-01'),
  ('u2', 'da2', 'kenji', 'SECRET-access-2', 'SECRET-refresh-2', '2027-02-01', '2027-03-01');
INSERT INTO instance_users (id, da_user_id, da_username, role) VALUES ('iu1', 'da1', 'mira', 'admin');
INSERT INTO instance_settings (id, team_invites_enabled, updated_at) VALUES ('singleton', true, now());
INSERT INTO admin_roles (id, user_id, role, granted_by) VALUES ('ar1', 'u1', 'admin', 'u1');
INSERT INTO api_keys (id, user_id, name, key_hash, key_prefix) VALUES ('k1', 'u1', 'ComfyUI', 'SECRET-key-hash', 'isk_1');
INSERT INTO galleries_cache (id, user_id, folder_id, name) VALUES ('gc1', 'u1', 'f1', 'Forest');
INSERT INTO note_folders (id, user_id, folder_id, last_username) VALUES ('nf1', 'u1', 'n1', 'someone');
INSERT INTO note_labels (id, user_id, name) VALUES ('nl1', 'u1', 'Fans');
INSERT INTO note_folder_labels (id, note_folder_id, label_id) VALUES ('nfl1', 'nf1', 'nl1');
INSERT INTO note_templates (id, user_id, name, body) VALUES ('nt1', 'u1', 'Thanks', 'Thank you!');
INSERT INTO browse_cache (id, cache_key, user_id, response_data) VALUES ('bc1', 'hot', 'u1', '{}');
INSERT INTO templates (id, user_id, type, name, content) VALUES
  ('t1', 'u1', 'tag', 'Forest', '["forest"]'), ('t2', 'u1', 'description', 'Short', '{"text": "Hi"}');
INSERT INTO thumbnail_backfill_runs (id, target_version, upper_bound_created_at, upper_bound_id, updated_at)
  VALUES ('tb1', 1, now(), 'x', now());

INSERT INTO price_presets (id, user_id, name, price, min_price, max_price, currency) VALUES
  ('p1', 'u1', 'Standard', 2500, NULL, NULL, 'USD'),
  ('p2', 'u1', 'Range', 2000, 2000, 4000, 'EUR');

INSERT INTO automations (id, user_id, name, enabled, kind, draft_selection_method, subscription_tier_name,
  subscription_target_tier_names, subscription_dry_run, auto_add_to_sale_queue, sale_queue_preset_id) VALUES
  ('evening', 'u1', 'Evening set', true, 'publishing', 'fifo', NULL, '{}', true, false, NULL),
  ('daily', 'u1', 'Daily gallery', true, 'publishing', 'random', NULL, '{}', true, false, NULL),
  ('sell', 'u1', 'For sale', true, 'publishing', 'lifo', NULL, '{}', true, true, 'p1'),
  ('tall', 'u1', 'Friday for Tall', true, 'subscription', 'lifo', 'Tall', '{Tall}', false, false, NULL),
  ('practice', 'u2', 'Practice', true, 'subscription', 'fifo', 'Tall', '{Tall}', true, false, NULL),
  ('off', 'u2', 'Old set', false, 'publishing', 'fifo', NULL, '{}', true, false, NULL);
INSERT INTO automation_schedule_rules (id, automation_id, type, time_of_day, interval_minutes,
  deviations_per_interval, daily_quota, days_of_week, priority, enabled) VALUES
  ('r-evening', 'evening', 'fixed_time', '13:00', NULL, 3, NULL, NULL, 0, true),
  ('r-weekend', 'evening', 'fixed_time', '16:00', NULL, 1, NULL, '["saturday", "sunday"]', 1, true),
  ('r-late', 'evening', 'fixed_time', '17:00', NULL, 1, NULL, '["friday", "saturday"]', 2, true),
  ('r-full', 'sell', 'fixed_time', '23:30', NULL, 1, NULL,
    '["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]', 0, true),
  ('r-tall', 'tall', 'fixed_time', '11:15', NULL, 5, NULL, '["friday"]', 0, true),
  ('r-practice', 'practice', 'fixed_time', '11:30', NULL, 5, NULL, '["friday"]', 0, true),
  ('r-off', 'off', 'fixed_time', '9:05', NULL, 1, NULL, '[]', 0, true),
  ('r-hours', 'off', 'fixed_interval', NULL, 120, 1, NULL, '["monday"]', 1, true),
  -- The old version stored "every day" also as a JSON null, which is no list
  ('r-hourly', 'off', 'fixed_interval', NULL, 60, 1, NULL, 'null', 2, true),
  ('r-daily', 'daily', 'daily_quota', NULL, NULL, NULL, 3, NULL, 0, true),
  ('r-many', 'daily', 'daily_quota', NULL, NULL, NULL, 50, '["sunday"]', 1, false);
INSERT INTO automation_default_values (id, automation_id, field_name, value, apply_if_empty) VALUES
  ('v1', 'evening', 'isMature', 'true', true), ('v2', 'evening', 'noAi', 'false', true),
  ('v3', 'evening', 'allowComments', 'false', false), ('v4', 'evening', 'tags', '["forest"]', true),
  ('v5', 'evening', 'displayResolution', '8', true);
INSERT INTO automation_schedule_occurrences (id, rule_id, scheduled_for) VALUES ('o1', 'r-evening', '2026-12-31 13:00');
INSERT INTO automation_execution_logs (id, automation_id, executed_at, scheduled_count, error_message, triggered_by_rule_type) VALUES
  ('l1', 'evening', '2026-12-31 13:00:02', 3, NULL, 'fixed_time'),
  ('l2', 'tall', '2026-12-25 11:15:02', 0, 'No dry-run-verified Sta.sh drafts available', 'fixed_time'),
  ('l3', 'daily', '2026-12-31 00:05', 1, NULL, 'daily_quota'),
  ('l4', 'off', '2026-12-31 08:00', 1, NULL, 'fixed_interval');

INSERT INTO comfy_connections (id, user_id, name, base_url) VALUES ('c1', 'u1', 'Workshop', 'http://comfy.invalid');
INSERT INTO generation_recipes (id, user_id, connection_id, name, enabled, workflow, workflow_hash, trigger_mode,
  schedule_time, days_of_week) VALUES
  ('g-stock', 'u1', 'c1', 'Keep in stock', true, '{"n": 1}', 'h1', 'inventory', NULL, '["monday"]'),
  ('g-morning', 'u1', 'c1', 'Every morning', true, '{"n": 2}', 'h2', 'scheduled_batch', '22:10', '["sunday", "wednesday"]'),
  ('g-hand', 'u2', 'c1', 'By hand', true, '{"n": 3}', 'h3', 'manual', NULL, NULL);
INSERT INTO generation_runs (id, user_id, recipe_id, output_key, status, trigger, workflow, workflow_hash,
  workflow_version, output_policy, error_message, created_at, completed_at)
SELECT 'old-' || n, 'u1', 'g-stock', 'old-' || n, 'failed', 'inventory',
  jsonb_build_object('node', jsonb_build_object('class_type', 'IsekaiUpload', 'inputs', '{}'::jsonb), 'text', repeat('forest ', 400)),
  'h1', 1, 'direct_to_draft', 'ComfyUI did not answer', timestamp '2026-10-01' + n * interval '1 minute', timestamp '2026-10-01' + n * interval '1 minute'
FROM generate_series(1, :runs) AS n;
INSERT INTO generation_runs (id, user_id, recipe_id, output_key, status, trigger, workflow, workflow_hash,
  workflow_version, output_policy, error_message, created_at, comfy_prompt_id) VALUES
  ('run-done', 'u1', 'g-morning', 'run-done:0', 'completed', 'scheduled', '{"n": 2}', 'h2', 1, 'manual_review', NULL, '2026-12-30', 'run-done'),
  ('run-late', 'u1', 'g-morning', 'run-late:0', 'timed_out', 'scheduled', '{"n": 2}', 'h2', 1, 'manual_review', 'Timed out', '2026-12-31', NULL),
  ('run-stop', 'u2', 'g-hand', 'run-stop:0', 'cancelled', 'manual', '{"n": 3}', 'h3', 1, 'manual_review', NULL, '2026-12-31', NULL),
  ('run-sent', 'u1', 'g-stock', 'run-sent:0', 'submitted', 'inventory', '{"n": 1, "node": {}}', 'h1b', 2, 'direct_to_draft', NULL, '2027-01-01', 'run-sent'),
  ('run-wait-1', 'u1', 'g-stock', 'run-wait-1:0', 'queued', 'inventory', '{"n": 1, "node": {}}', 'h1b', 2, 'direct_to_draft', NULL, '2027-01-01', NULL),
  ('run-wait-2', 'u1', 'g-stock', 'run-wait-2:0', 'queued', 'inventory', '{"n": 1, "node": {}}', 'h1b', 2, 'direct_to_draft', NULL, '2027-01-01', NULL);

INSERT INTO deviations (id, user_id, status, title, tags, gallery_ids) VALUES
  ('review', 'u1', 'review', 'In review', '{}', '{}'),
  ('ready', 'u1', 'draft', 'Ready', '{forest}', '{f1}'),
  ('ready-2', 'u2', 'draft', 'Ready too', '{}', '{}');
INSERT INTO deviations (id, user_id, status, title, tags, gallery_ids, discarded_at, purge_after)
  VALUES ('trash', 'u1', 'trashed', 'Thrown away', '{}', '{}', '2026-12-30', '2027-01-06');
INSERT INTO deviations (id, user_id, status, title, tags, gallery_ids, scheduled_at, actual_publish_at, jitter_seconds,
  error_message, stash_item_id, stashed_at, last_retry_at, retry_count, execution_lock_id, execution_locked_at, upload_mode, stash_only, automation_id) VALUES
  ('dated', 'u1', 'draft', 'A date, no error', '{}', '{}', '2026-11-01', '2026-11-01', 0, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'single', false, NULL),
  ('dated-failed', 'u1', 'draft', 'A date and an error', '{}', '{}', '2026-11-01', '2026-11-01 00:02', 120, 'Too many tags', NULL, NULL, '2026-11-01', 6, 'old-lock', '2026-11-01', 'single', false, NULL),
  ('dated-stash', 'u1', 'draft', 'May be live', '{}', '{}', '2026-11-02', '2026-11-02', 0, NULL, 'st1', NULL, '2026-11-02', 3, NULL, NULL, 'single', false, NULL),
  ('private', 'u1', 'draft', 'Private copy', '{}', '{}', NULL, NULL, 0, NULL, 'st2', '2026-12-20', NULL, 0, NULL, NULL, 'single', false, NULL),
  ('planned', 'u1', 'scheduled', 'Planned', '{}', '{}', '2027-01-05 12:30', '2027-01-05 12:31', 60, NULL, NULL, NULL, NULL, 4, NULL, NULL, 'single', false, 'evening'),
  ('planned-2', 'u2', 'scheduled', 'Planned for the other', '{}', '{}', '2027-01-06 12:30', '2027-01-06 12:30', 0, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'single', false, NULL),
  ('planned-many', 'u1', 'scheduled', 'Three in one', '{}', '{}', '2027-01-06', '2027-01-06', 0, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'multiple', false, NULL),
  ('sending', 'u1', 'publishing', 'Being sent', '{}', '{}', '2027-01-01', '2027-01-01', 0, NULL, NULL, NULL, NULL, 2, 'lock', '2027-01-01', 'single', false, NULL),
  ('uploading', 'u1', 'uploading', 'Being uploaded', '{}', '{}', '2027-01-01', '2027-01-01', 0, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'single', true, 'tall'),
  ('failed', 'u1', 'failed', 'Failed', '{}', '{}', NULL, NULL, 0, 'Bad file', NULL, NULL, '2026-12-01', 1, NULL, NULL, 'single', false, NULL);
INSERT INTO deviations (id, user_id, status, title, tags, gallery_ids, published_at, stash_item_id, deviation_id, deviation_url,
  post_count_incremented, upload_mode, generation_run_id, generation_output_key) VALUES
  ('live', 'u1', 'published', 'Live', '{}', '{}', '2026-12-29', 'st3', 'DA-3', 'https://example.invalid/3', true, 'single', 'run-done', 'run-done:0'),
  ('live-2', 'u1', 'published', 'Live two', '{}', '{}', '2026-12-28', 'st4', 'DA-4', 'https://example.invalid/4', true, 'multiple', NULL, NULL),
  ('live-3', 'u1', 'published', 'Live three', '{}', '{}', '2026-12-27', NULL, 'DA-5', 'https://example.invalid/5', true, 'single', NULL, NULL),
  ('stashed', 'u1', 'stashed', 'Only private', '{}', '{}', NULL, 'st5', NULL, NULL, false, 'single', NULL, NULL);
INSERT INTO deviation_files (id, deviation_id, original_filename, storage_key, storage_url, mime_type, file_size, sort_order)
SELECT d.id || '-' || n, d.id, n || '.png', 'images/' || d.id || '-' || n || '.png', 'http://storage.invalid/' || d.id, 'image/png', 1000, n
FROM deviations d CROSS JOIN LATERAL generate_series(1, CASE WHEN d.upload_mode = 'multiple' THEN 3 ELSE 1 END) AS n;
INSERT INTO deviation_file_variants (id, deviation_file_id, kind, version, width, height, format, storage_key, file_size)
  VALUES ('fv1', 'ready-1', 'thumbnail', 1, 400, 400, 'webp', 'thumbs/ready-400.webp', 100);

INSERT INTO sale_queue (id, user_id, deviation_id, price_preset_id, price, status, attempts, last_attempt_at, processing_by, locked_at) VALUES
  ('s1', 'u1', 'live', 'p1', 2500, 'pending', 0, NULL, NULL, NULL),
  ('s2', 'u1', 'live-2', 'p2', 3100, 'completed', 1, '2026-12-28', NULL, NULL);
INSERT INTO subscription_queue (id, user_id, deviation_id, automation_id, target_tier_name, target_tier_names, dry_run,
  idempotency_key, status, processing_by, locked_at, last_attempt_at) VALUES
  ('q1', 'u1', 'private', 'tall', 'Tall', '{Tall}', true, 'i1', 'completed', NULL, NULL, '2026-12-20'),
  ('q2', 'u1', 'private', 'tall', 'Tall', '{Tall}', false, 'i2', 'processing', 'helper', '2027-01-01', '2027-01-01'),
  ('q3', 'u1', 'uploading', 'tall', 'Tall', '{Tall}', true, 'i3', 'pending', NULL, NULL, NULL);
-- Its values do not matter to the checks, only that they come back the same
UPDATE deviations SET generation_qa = '{"score": 0.5}', description = 'Quotes "here", a \ and' || chr(10) || 'a new line' WHERE id = 'ready';
