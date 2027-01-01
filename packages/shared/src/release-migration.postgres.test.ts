/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * The data changes of the 2027-01 release, on a real Postgres. It works in a schema of its own:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter @isekai/shared exec vitest run release-migration
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spreadDay } from './spread.js';

const databaseUrl = process.env.INTEGRATION_DATABASE_URL;
const folder = resolve(__dirname, '../prisma/migrations');
const RELEASE = '20270101000000_reliability_release';
const sql = (name: string) => readFileSync(resolve(folder, name, 'migration.sql'), 'utf8');

describe.skipIf(!databaseUrl)('the release migration', () => {
  let db: pg.Client;
  const rows = async (query: string, values: unknown[] = []) =>
    (await db.query(query, values)).rows;
  const migrate = () => db.query(sql(RELEASE));

  const addAutomation = (id: string, fields = '', values = '') =>
    db.query(
      `INSERT INTO automations (id, user_id, name, enabled, draft_selection_method${fields})
       VALUES ('${id}', 'u', '${id}', true, 'fifo'${values})`
    );
  const addQuota = (automationId: string, count: number, days: string[] | null = null) =>
    db.query(
      `INSERT INTO automation_schedule_rules
         (id, automation_id, type, daily_quota, days_of_week, priority, enabled)
       VALUES ($1, $2, 'daily_quota', $3, $4, $5, $6)`,
      [`${automationId}-${count}`, automationId, count, JSON.stringify(days), count, count !== 99]
    );

  beforeAll(async () => {
    db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
  });
  afterAll(async () => {
    await db.query('DROP SCHEMA IF EXISTS release_migration CASCADE');
    await db.end();
  });

  beforeEach(async () => {
    await db.query('DROP SCHEMA IF EXISTS release_migration CASCADE');
    await db.query('CREATE SCHEMA release_migration');
    await db.query('SET search_path TO release_migration');
    const earlier = readdirSync(folder).filter((name) => /^\d/.test(name) && name < RELEASE);
    for (const name of earlier.sort()) await db.query(sql(name));
    await db.query(
      `INSERT INTO users
         (id, deviantart_id, username, access_token, refresh_token, token_expires_at, refresh_token_expires_at)
       VALUES ('u', 'u', 'u', 'x', 'x', now(), now()), ('v', 'v', 'v', 'x', 'x', now(), now())`
    );
  });

  it('works on a database without automations', async () => {
    await db.query('DELETE FROM users');
    await migrate();
    expect(await rows('SELECT * FROM automation_schedule_rules')).toEqual([]);
  });

  it('turns every daily number into the times of spreadDay', async () => {
    for (let count = 1; count <= 100; count++) {
      await addAutomation(`a${count}`);
      await addQuota(`a${count}`, count, count === 3 ? ['monday', 'friday'] : null);
    }
    await migrate();

    const rules = await rows('SELECT * FROM automation_schedule_rules ORDER BY time_of_day');
    for (let count = 1; count <= 100; count++) {
      const own = rules.filter((rule) => rule.automation_id === `a${count}`);
      expect(
        own.map((rule) => ({ time: rule.time_of_day, posts: rule.deviations_per_interval }))
      ).toEqual(spreadDay(count));
      for (const rule of own) {
        expect(rule).toMatchObject({
          type: 'fixed_time',
          enabled: count !== 99,
          priority: count,
          next_run_at: null,
          // What tells these times from typed ones
          daily_quota: count,
          days_of_week: count === 3 ? ['monday', 'friday'] : null,
        });
      }
    }

    const notices = Object.fromEntries(
      (await rows('SELECT id, notice FROM automations')).map(({ id, notice }) => [id, notice])
    );
    expect(notices.a1).toBe(
      'Was "1 a day" starting at midnight. Now at 15:30. Change the times if you like.'
    );
    expect(notices.a3).toBe(
      'Was "3 a day" starting at midnight. Now at 10:30, 15:30 and 20:30. Change the times if you like.'
    );
    expect(notices.a50).toBe(
      'Was "50 a day" starting at midnight. Now spread over the whole day. Change the times if you like.'
    );
    // Its rule was off
    expect(notices.a99).toBeNull();
  });

  it('leaves other rules as they were', async () => {
    await addAutomation('a');
    await db.query(
      `INSERT INTO automation_schedule_rules (id, automation_id, type, time_of_day, interval_minutes, daily_quota)
       VALUES ('time', 'a', 'fixed_time', '13:00', NULL, 7), ('interval', 'a', 'fixed_interval', NULL, 60, NULL)`
    );
    await migrate();
    expect(
      await rows(
        'SELECT id, type, time_of_day, interval_minutes, daily_quota FROM automation_schedule_rules ORDER BY id'
      )
    ).toEqual([
      {
        id: 'interval',
        type: 'fixed_interval',
        time_of_day: null,
        interval_minutes: 60,
        daily_quota: null,
      },
      {
        id: 'time',
        type: 'fixed_time',
        time_of_day: '13:00',
        interval_minutes: null,
        daily_quota: null,
      },
    ]);
    expect(await rows('SELECT enabled, notice FROM automations')).toEqual([
      { enabled: true, notice: null },
    ]);
  });

  it('switches off what only practised, and leaves live ones on', async () => {
    const fields =
      ', kind, subscription_tier_name, subscription_target_tier_names, subscription_dry_run';
    await addAutomation('practice', fields, ", 'subscription', 'Tall', '{Tall}', true");
    await addAutomation('live', fields, ", 'subscription', 'Tall', '{Tall}', false");
    await addAutomation('public', ', subscription_dry_run', ', true');
    await migrate();
    expect(
      await rows(
        'SELECT id, enabled, subscription_dry_run AS practice, notice FROM automations ORDER BY id'
      )
    ).toEqual([
      { id: 'live', enabled: true, practice: false, notice: null },
      {
        id: 'practice',
        enabled: false,
        practice: false,
        notice: expect.stringContaining('only practised'),
      },
      { id: 'public', enabled: true, practice: false, notice: null },
    ]);
  });

  it('keeps what on/off values really did', async () => {
    await addAutomation('a');
    await db.query(
      `INSERT INTO automation_default_values (id, automation_id, field_name, value, apply_if_empty) VALUES
         ('1', 'a', 'isMature', 'true', true), ('2', 'a', 'noAi', 'false', true),
         ('3', 'a', 'allowComments', 'false', false), ('4', 'a', 'tags', '["x"]', true),
         ('5', 'a', 'displayResolution', '8', true)`
    );
    await migrate();
    expect(
      await rows('SELECT field_name, apply_if_empty FROM automation_default_values ORDER BY id')
    ).toEqual([
      { field_name: 'isMature', apply_if_empty: false },
      { field_name: 'allowComments', apply_if_empty: false },
      { field_name: 'tags', apply_if_empty: true },
      { field_name: 'displayResolution', apply_if_empty: true },
    ]);
  });

  it('fills the new columns of old runs, sales and accounts', async () => {
    await addAutomation('a');
    await db.query(
      `INSERT INTO automation_execution_logs (id, automation_id, executed_at, scheduled_count, triggered_by_rule_type)
       VALUES ('1', 'a', '2026-12-01', 2, 'fixed_time'), ('2', 'a', '2026-12-02', 0, 'manual_backfill')`
    );
    await db.query(
      `INSERT INTO price_presets (id, user_id, name, price, currency) VALUES ('p', 'u', 'p', 500, 'EUR')`
    );
    await db.query(
      `INSERT INTO deviations (id, user_id, title, status) VALUES ('d', 'u', 'd', 'published')`
    );
    await db.query(
      `INSERT INTO sale_queue (id, user_id, deviation_id, price_preset_id, price, last_attempt_at)
       VALUES ('s', 'u', 'd', 'p', 500, '2026-12-25')`
    );
    await migrate();

    expect(
      await rows(
        `SELECT planned_for = executed_at AS planned, outcome, is_manual, requested_count
         FROM automation_execution_logs ORDER BY id`
      )
    ).toEqual([
      { planned: true, outcome: 'done', is_manual: false, requested_count: null },
      { planned: true, outcome: 'nothing', is_manual: true, requested_count: null },
    ]);
    expect(await rows('SELECT currency FROM sale_queue')).toEqual([{ currency: 'EUR' }]);
    expect(
      await rows('SELECT id, helper_last_seen_at::date::text AS seen FROM users ORDER BY id')
    ).toEqual([
      { id: 'u', seen: '2026-12-25' },
      { id: 'v', seen: null },
    ]);
  });
});
