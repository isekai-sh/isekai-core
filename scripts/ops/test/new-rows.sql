-- What the new version can have written before somebody goes back to the old one.
INSERT INTO deviations (id, user_id, status, title, tags, gallery_ids, scheduled_at, actual_publish_at, stash_item_id, upload_mode, retry_count, trashed_from) VALUES
  ('n-live', 'u1', 'scheduled', 'Live, not saved', '{}', '{}', '2027-01-01', '2027-01-01', NULL, 'single', 1, NULL),
  ('n-unknown', 'u1', 'publishing', 'Was being sent', '{}', '{}', '2027-01-01', '2027-01-01', 'st8', 'single', 1, NULL),
  ('n-part', 'u1', 'scheduled', 'One of three is live', '{}', '{}', '2027-01-02', '2027-01-02', NULL, 'multiple', 1, NULL),
  ('n-edited', 'u1', 'scheduled', 'Edited after the upload', '{}', '{}', '2027-01-02', '2027-01-02', 'st9', 'single', 7, NULL),
  ('n-rejected', 'u1', 'trashed', 'Rejected', '{}', '{}', NULL, NULL, NULL, 'single', 0, 'review'),
  ('n-sold', 'u1', 'published', 'Sold for a typed price', '{}', '{}', NULL, NULL, NULL, 'single', 0, NULL),
  ('n-sold-2', 'u1', 'published', 'Sold in another currency', '{}', '{}', NULL, NULL, NULL, 'single', 0, NULL);
UPDATE deviations SET thumbnail_key = 'kept/n-sold.webp', deviation_id = 'DA-9' WHERE id = 'n-sold';
INSERT INTO deviation_files (id, deviation_id, original_filename, storage_key, storage_url, mime_type, file_size, sort_order,
  publish_state, publish_started_at, da_deviation_id, da_url, stash_item_id, stash_outdated) VALUES
  ('nf-live', 'n-live', 'a.png', 'n/1', 'x', 'image/png', 1, 0, 'published', '2027-01-01 00:01', 'DA-7', 'https://example.invalid/7', 'st7', false),
  ('nf-unknown', 'n-unknown', 'a.png', 'n/2', 'x', 'image/png', 1, 0, 'started', '2027-01-01 00:01', NULL, NULL, 'st8', false),
  ('nf-part-1', 'n-part', 'a.png', 'n/3', 'x', 'image/png', 1, 0, 'pending', NULL, NULL, NULL, NULL, false),
  ('nf-part-2', 'n-part', 'b.png', 'n/4', 'x', 'image/png', 1, 1, 'published', '2027-01-01', 'DA-8', 'https://example.invalid/8', 'st8b', false),
  ('nf-part-3', 'n-part', 'c.png', 'n/5', 'x', 'image/png', 1, 2, 'pending', NULL, NULL, NULL, NULL, false),
  ('nf-edited', 'n-edited', 'a.png', 'n/6', 'x', 'image/png', 1, 0, 'pending', NULL, NULL, NULL, 'st9', true),
  ('nf-rejected', 'n-rejected', 'a.png', 'n/7', 'x', 'image/png', 1, 0, 'pending', NULL, NULL, NULL, NULL, false);
INSERT INTO sale_queue (id, user_id, deviation_id, price_preset_id, price, currency, status) VALUES
  ('n-s1', 'u1', 'n-sold', NULL, 1234, 'USD', 'processing'), ('n-s2', 'u1', 'n-sold-2', 'p1', 999, 'GBP', 'pending');
UPDATE price_presets SET archived_at = '2027-01-01' WHERE id = 'p2';
INSERT INTO storage_deletions (id, storage_key) VALUES ('sd1', 'images/gone.png'), ('sd2', 'n/7');

INSERT INTO automations (id, user_id, name, enabled, draft_selection_method) VALUES ('n-auto', 'u2', 'Made in the new version', true, 'fifo');
INSERT INTO automation_schedule_rules (id, automation_id, type, time_of_day, interval_minutes, deviations_per_interval, days_of_week, next_run_at, next_run_timezone) VALUES
  ('n-early', 'n-auto', 'fixed_time', '06:57', NULL, 1, '["monday"]', '2027-01-03 23:57', 'Asia/Jakarta'),
  ('n-every', 'n-auto', 'fixed_time', '12:00', NULL, 1, '[]', '2027-01-02 05:00', 'Asia/Jakarta'),
  ('n-hours', 'n-auto', 'fixed_interval', NULL, 120, 1, NULL, '2027-01-02 05:00', 'Asia/Jakarta');
INSERT INTO automation_execution_logs (id, automation_id, rule_id, planned_for, executed_at, outcome, reason_code)
  VALUES ('n-log', 'n-auto', 'n-hours', '2027-01-01', '2027-01-01', 'nothing', 'no_images');

INSERT INTO agent_keys (id, user_id, name, key_hash, key_prefix, permissions, expires_at)
  VALUES ('ak1', 'u1', 'Claude', 'SECRET-agent-hash', 'isa_1', '{edit,schedule}', '2027-06-01');
INSERT INTO agent_key_accounts (key_id, user_id) VALUES ('ak1', 'u1');
INSERT INTO agent_requests (id, key_id, user_id, request_id, kind, post_ids, expires_at)
  VALUES ('rq1', 'ak1', 'u1', 'x', 'publish_now', '{planned}', '2027-01-02');
INSERT INTO agent_activity (id, key_id, tool) VALUES ('ac1', 'ak1', 'schedule_posts');
INSERT INTO agent_activity_accounts (activity_id, user_id, post_ids) VALUES ('ac1', 'u1', '{planned}');
UPDATE deviations SET scheduled_by_agent_key_id = 'ak1', upload_batch_id = 'b1', automation_run_id = 'n-log' WHERE id = 'planned';
