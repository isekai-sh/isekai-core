/**
 * The checks and repairs for the 2027-01 release, on real servers. It starts a throwaway Postgres
 * and Redis of its own and removes them again. Needs Docker with both images, and the git history:
 *   pnpm exec vitest run --root scripts/ops
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { firstRun, runAfter } from '../../packages/shared/src/schedule.js';

const root = resolve(__dirname, '../..');
const shared = join(root, 'packages/shared');
const RELEASE = '20270101000000_reliability_release';
/** The last commit with the schema of the version before */
const OLD_COMMIT = '23e5633';
const name = `isekai-ops-test-${process.pid}`;
const pg = `${name}-pg`;
const redis = `${name}-redis`;
let folder: string;
let port: string;

interface Result {
  ok: boolean;
  out: string;
  err: string;
}

function run(
  command: string,
  args: string[],
  options: { input?: string | Buffer; env?: object; cwd?: string } = {}
): Result {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    input: options.input ?? '',
    env: { ...process.env, ...options.env },
    cwd: options.cwd,
    maxBuffer: 1 << 30,
  });
  if (error) throw error;
  return { ok: status === 0, out: String(stdout), err: String(stderr) };
}

function must(result: Result): string {
  if (!result.ok) throw new Error(`${result.err}\n${result.out}`);
  return result.out;
}

const inPostgres = (args: string[], input?: string | Buffer) =>
  run('docker', ['exec', '-i', pg, ...args], { input });
/** ops.sh as an operator runs it */
const ops = (database: string, args: string[], input?: string | Buffer) =>
  run(
    'docker',
    ['exec', '-i', '-e', `PGDATABASE=${database}`, pg, 'sh', '/tmp/ops/ops.sh', ...args],
    { input }
  );
const sql = (database: string, text: string, ...options: string[]) =>
  must(
    inPostgres(
      ['psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', ...options, '-U', 'isekai', '-d', database],
      text
    )
  ).trim();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rows = <T = Record<string, any>>(database: string, query: string): T[] =>
  JSON.parse(sql(database, `SELECT coalesce(json_agg(x), '[]') FROM (${query}) x;`));
const copyOf = (template: string, database: string) => {
  sql(
    'postgres',
    `DROP DATABASE IF EXISTS ${database};\nCREATE DATABASE ${database} TEMPLATE ${template};`
  );
  return database;
};
const save = (file: string, text: string) =>
  must(inPostgres(['sh', '-c', `cat > /tmp/${file}`], text)) ?? file;

const prisma = (kind: 'old' | 'new', args: string[], database = 'postgres') =>
  run(join(shared, 'node_modules/.bin/prisma'), args, {
    cwd: join(folder, kind),
    env: {
      DATABASE_URL: `postgresql://isekai:test@127.0.0.1:${port}/${database}`,
      CHECKPOINT_DISABLE: '1',
    },
  });
const migrate = (kind: 'old' | 'new', database: string) =>
  must(prisma(kind, ['migrate', 'deploy'], database));
const useEveryTable = (kind: 'old' | 'new', database: string): Record<string, number> =>
  JSON.parse(
    must(
      run('node', [join(__dirname, 'test/use-every-table.mjs'), join(folder, kind, 'client')], {
        env: { DATABASE_URL: `postgresql://isekai:test@127.0.0.1:${port}/${database}` },
      })
    )
  );

/** Tables, columns, defaults, indexes, constraints and types, in an order that does not matter */
const schemaOf = (database: string) =>
  rows(
    database,
    `SELECT 'column' AS kind, table_name || '.' || column_name AS name,
       concat_ws(' ', udt_name, is_nullable, column_default, datetime_precision) AS text
     FROM information_schema.columns WHERE table_schema = 'public'
     UNION ALL SELECT 'index', indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
     UNION ALL SELECT 'constraint', conrelid::regclass || '.' || conname, pg_get_constraintdef(oid)
       FROM pg_constraint WHERE connamespace = 'public'::regnamespace
     UNION ALL SELECT 'type', t.typname, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
       FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
       WHERE t.typnamespace = 'public'::regnamespace GROUP BY t.typname
     ORDER BY 1, 2`
  );

/** Every row with all its columns. `without` leaves columns out. */
const contentOf = (database: string, table: string, without: string[] = []) =>
  rows(
    database,
    `SELECT to_jsonb(t) ${without.map((column) => `- '${column}'`).join(' ')} AS row FROM ${table} t ORDER BY id`
  );

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'isekai-ops-'));
  for (const kind of ['old', 'new'] as const) {
    const home = join(folder, kind);
    mkdirSync(join(home, 'prisma/migrations'), { recursive: true });
    symlinkSync(join(shared, 'node_modules'), join(home, 'node_modules'));
    cpSync(join(shared, 'prisma.config.ts'), join(home, 'prisma.config.ts'));
    const schema =
      kind === 'new'
        ? readFileSync(join(shared, 'prisma/schema.prisma'), 'utf8')
        : must(
            run('git', ['-C', root, 'show', `${OLD_COMMIT}:packages/shared/prisma/schema.prisma`])
          );
    writeFileSync(
      join(home, 'prisma/schema.prisma'),
      schema.replace(
        'provider = "prisma-client-js"',
        'provider = "prisma-client-js"\n  output = "../client"'
      )
    );
    for (const entry of readdirSync(join(shared, 'prisma/migrations'))) {
      if (kind === 'old' && entry === RELEASE) continue;
      cpSync(join(shared, 'prisma/migrations', entry), join(home, 'prisma/migrations', entry), {
        recursive: true,
      });
    }
  }

  must(
    run('docker', [
      'run',
      '-d',
      '--rm',
      '--pull',
      'never',
      '--name',
      pg,
      '-e',
      'POSTGRES_USER=isekai',
      '-e',
      'POSTGRES_PASSWORD=test',
      '-e',
      'POSTGRES_DB=isekai',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-p',
      '127.0.0.1::5432',
      process.env.POSTGRES_IMAGE ?? 'postgres:17.7-alpine',
    ])
  );
  must(
    run('docker', [
      'run',
      '-d',
      '--rm',
      '--pull',
      'never',
      '--name',
      redis,
      process.env.REDIS_IMAGE ?? 'redis:7-alpine',
    ])
  );
  port = must(run('docker', ['port', pg, '5432']))
    .trim()
    .split(':')
    .at(-1)!;
  // The server of the image restarts once after it has made the database
  for (let tries = 0; ; tries++) {
    if (
      run('docker', ['exec', pg, 'psql', '-h', '127.0.0.1', '-U', 'isekai', '-c', 'SELECT 1'], {
        env: {},
      }).ok
    )
      break;
    if (tries > 100) throw new Error('Postgres did not start');
    await new Promise((done) => setTimeout(done, 200));
  }
  must(run('docker', ['cp', __dirname, `${pg}:/tmp/ops`]));

  must(prisma('old', ['generate']));
  must(prisma('new', ['generate']));
  sql('postgres', 'CREATE DATABASE before;');
  migrate('old', 'before');
  sql('before', readFileSync(join(__dirname, 'test/seed.sql'), 'utf8'), '-v', 'runs=5');
  copyOf('before', 'after');
  migrate('new', 'after');
  save('before.jsonl', must(ops('before', ['pre-check'])));
});

afterAll(() => {
  run('docker', ['rm', '-f', pg, redis]);
  if (folder) rmSync(folder, { recursive: true, force: true });
});

describe('the whole way, with 96,000 generation runs', () => {
  it('goes forward, back and forward again without losing anything', () => {
    sql('postgres', 'CREATE DATABASE live;');
    migrate('old', 'live');
    const oldSchema = schemaOf('live');
    sql('live', readFileSync(join(__dirname, 'test/seed.sql'), 'utf8'), '-v', 'runs=96000');

    // Pre-check, dump, and a copy of the dump that is the same
    const list = must(ops('live', ['pre-check']));
    save('live.jsonl', list);
    const header = JSON.parse(list.split('\n')[0]);
    expect(header.numbers).toMatchObject({
      'drafts with a date': 3,
      'drafts with a date and a Sta.sh id': 1,
      'generation runs': 96006,
      'generation runs: queued': 2,
      'generation runs: submitted': 1,
      'saved prices with a range': 1,
      'automation rules: daily_quota': 2,
    });
    must(inPostgres(['sh', '-c', 'pg_dump -U isekai -Fc live > /tmp/live.dump']));
    expect(
      must(
        inPostgres([
          'sh',
          '-c',
          'PGDATABASE=live sh /tmp/ops/ops.sh restore live_copy /tmp/live.jsonl < /tmp/live.dump',
        ])
      )
    ).toContain('The copy is complete');

    migrate('new', 'live');
    const passed = must(ops('live', ['post-check', '/tmp/live.jsonl']));
    expect(passed).toContain('Post-check passed');
    must(ops('live', ['convert-times', 'UTC', 'Asia/Jakarta', '--apply']));
    must(ops('live', ['cancel-runs', 'run-sent', 'run-wait-1', 'run-wait-2']));
    sql('live', 'VACUUM FULL ANALYZE generation_runs;');
    sql('live', readFileSync(join(__dirname, 'test/new-rows.sql'), 'utf8'));

    // Back, where the old client finds the schema and the data that it knows
    must(ops('live', ['rollback', '--apply']));
    expect(schemaOf('live')).toEqual(oldSchema);
    expect(migrate('old', 'live')).toContain('No pending migrations to apply');
    const tables = useEveryTable('old', 'live');
    expect(Object.keys(tables)).toHaveLength(
      Number(must(run('grep', ['-c', '^model ', join(folder, 'old/prisma/schema.prisma')])))
    );
    for (const table of ['users', 'templates', 'api_keys', 'galleries_cache', 'instance_users']) {
      expect(contentOf('live', table), table).toEqual(contentOf('live_copy', table));
    }
    const typed = `SELECT id, lpad(time_of_day, 5, '0') AS time, nullif(days_of_week, '[]') AS days
      FROM automation_schedule_rules WHERE id LIKE 'r-%' AND type = 'fixed_time' ORDER BY id`;
    expect(rows('live', typed)).toEqual(rows('live_copy', typed));

    // And forward again
    save('again.jsonl', must(ops('live', ['pre-check'])));
    migrate('new', 'live');
    expect(must(ops('live', ['post-check', '/tmp/again.jsonl']))).toContain('Post-check passed');
    must(ops('live', ['reapply', '--apply']));
    must(ops('live', ['convert-times', 'UTC', 'Asia/Jakarta', '--apply']));
    expect(
      rows('live', "SELECT time_of_day FROM automation_schedule_rules WHERE id = 'r-evening'")
    ).toEqual([{ time_of_day: '20:00' }]);
  });
});

describe('the version of the schema', () => {
  it('is checked before anything else', () => {
    for (const args of [
      ['post-check', '/tmp/before.jsonl'],
      ['convert-times', 'UTC', 'Asia/Jakarta'],
      ['cancel-runs'],
      ['rollback'],
      ['reapply'],
    ]) {
      expect(ops('before', args).err, args[0]).toContain('STOP: this database is not updated yet');
    }
    for (const command of ['pre-check', 'compare-workflows']) {
      const result = ops('after', [command]);
      expect(result).toMatchObject({ ok: false, out: '' });
      expect(result.err).toContain('STOP: this database is updated already');
    }
    expect(ops('postgres', ['pre-check']).err).toContain('is not a database of Isekai');
  });

  it('stops at missing, unknown and unfinished migrations', () => {
    const change = (text: string) => {
      const database = copyOf('before', 'wrong');
      sql(database, text);
      const result = ops(database, ['pre-check']);
      expect(result.ok).toBe(false);
      return result.err;
    };
    expect(change("DELETE FROM _prisma_migrations WHERE migration_name LIKE '%qa'")).toContain(
      'are missing: 20260907000000_add_generation_qa'
    );
    expect(
      change(
        "UPDATE _prisma_migrations SET migration_name = '20280101_next' WHERE migration_name LIKE '%qa'"
      )
    ).toContain('STOP');
    expect(
      change(
        "INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at) VALUES ('x', 'x', '20280101_next', now())"
      )
    ).toContain('does not know: 20280101_next');
    expect(
      change("UPDATE _prisma_migrations SET finished_at = NULL WHERE migration_name LIKE '%qa'")
    ).toContain('did not finish');
  });

  it('changes nothing while a service is connected', async () => {
    const database = copyOf('after', 'busy');
    must(
      run('docker', [
        'exec',
        '-d',
        '-e',
        'PGAPPNAME=backend',
        pg,
        'psql',
        '-U',
        'isekai',
        '-d',
        database,
        '-c',
        'SELECT pg_sleep(600)',
      ])
    );
    while (
      sql('postgres', `SELECT count(*) FROM pg_stat_activity WHERE datname = '${database}'`) === '0'
    ) {
      await new Promise((done) => setTimeout(done, 50));
    }
    for (const args of [
      ['convert-times', 'UTC', 'Asia/Jakarta', '--apply'],
      ['cancel-runs', 'run-sent'],
      ['rollback', '--times-in', 'UTC', '--apply'],
    ]) {
      expect(ops(database, args).err, args[0]).toContain(
        'STOP: something is still connected to this database (backend)'
      );
    }
    sql(
      'postgres',
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}'`
    );
  });
});

describe('pre-check', () => {
  it('changes nothing, and keeps people and machine apart', () => {
    const database = copyOf('before', 'reading');
    const first = ops(database, ['pre-check']);
    const second = ops(database, ['pre-check']);
    const lines = (text: string) =>
      text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    expect(lines(first.out).slice(1)).toEqual(lines(second.out).slice(1));
    expect(first.err).toContain('May be live');
    expect(first.err).toContain('Pre-check done');

    const { details } = lines(first.out)[0];
    expect(details.may_be_live.map(({ id }: { id: string }) => id)).toEqual(['dated-stash']);
    expect(details.dated_drafts.map(({ id }: { id: string }) => id)).toEqual([
      'dated',
      'dated-failed',
      'dated-stash',
    ]);
    expect(details.unfinished_runs.map(({ id }: { id: string }) => id).sort()).toEqual([
      'run-sent',
      'run-wait-1',
      'run-wait-2',
    ]);
    expect(details.sending.map(({ id }: { id: string }) => id)).toEqual(['sending', 'uploading']);
    expect(details.rules_that_never_ran).toMatchObject([{ id: 'r-off' }]);
  });

  it('prints no secrets', () => {
    for (const text of [
      ops('before', ['pre-check']),
      ops('after', ['post-check', '/tmp/before.jsonl']),
    ]) {
      expect(text.out + text.err).not.toContain('SECRET');
    }
  });

  it('finds runs that share a hash but not the workflow', () => {
    expect(ops('before', ['compare-workflows'])).toMatchObject({ ok: true });
    const database = copyOf('before', 'hashes');
    sql(database, `UPDATE generation_runs SET workflow = '{"n": 9}' WHERE id = 'old-3'`);
    expect(ops(database, ['compare-workflows']).err).toContain('STOP: some runs share a hash');
  });

  it('tells what changed between two lists, and stops if something is gone', () => {
    const database = copyOf('before', 'later');
    sql(
      database,
      `INSERT INTO deviations (id, user_id, title, tags, gallery_ids) VALUES ('fresh', 'u1', 'x', '{}', '{}')`
    );
    save('later.jsonl', must(ops(database, ['pre-check'])));
    const more = must(ops(database, ['compare', '/tmp/before.jsonl', '/tmp/later.jsonl']));
    expect(more).toMatch(/posts: draft +\| +6 \| +7/);
    sql(database, "DELETE FROM subscription_queue WHERE id = 'q1'");
    save('later.jsonl', must(ops(database, ['pre-check'])));
    expect(ops(database, ['compare', '/tmp/before.jsonl', '/tmp/later.jsonl']).err).toContain(
      'STOP: 1 row(s) of the first list are gone'
    );
  });
});

describe('post-check', () => {
  it('passes after the migration and says what was meant to change', () => {
    const { ok, out } = ops('after', ['post-check', '/tmp/before.jsonl']);
    expect(ok).toBe(true);
    expect(out).toMatch(/daily numbers that became times +\| +2/);
    expect(out).toMatch(/drafts with a date or that may be live, now Failed +\| +2/);
    expect(out).toMatch(/drafts whose old date was cleared +\| +1/);
    expect(out).toMatch(/automations that only practised, now Off +\| +1/);
    expect(out).toMatch(/generators that are paused now +\| +1/);
  });

  // Each of these is something that a wrong migration, or somebody in between, could do
  it.each([
    [
      'a post is gone',
      "DELETE FROM deviation_files WHERE deviation_id = 'ready'; DELETE FROM deviations WHERE id = 'ready'",
      /deviations +\| ready +\| is gone/,
    ],
    [
      'a file is gone',
      "DELETE FROM deviation_files WHERE id = 'live-2-3'",
      /deviation_files +\| live-2-3 +\| is gone/,
    ],
    [
      'a file points to another image',
      "UPDATE deviation_files SET storage_key = 'x' WHERE id = 'ready-1'",
      /ready-1 +\| has changed/,
    ],
    [
      'a title changed',
      "UPDATE deviations SET title = 'x' WHERE id = 'ready'",
      /ready +\| has changed/,
    ],
    [
      'a draft went live',
      "UPDATE deviations SET status = 'published' WHERE id = 'ready'",
      /status should be "draft" but is "published"/,
    ],
    [
      'a failed post is a draft again',
      "UPDATE deviations SET status = 'draft' WHERE id = 'dated-failed'",
      /status should be "failed" but is "draft"/,
    ],
    [
      'a planned time moved',
      "UPDATE deviations SET scheduled_at = '2027-01-09' WHERE id = 'planned'",
      /planned +\| scheduled_at should be/,
    ],
    [
      'a post that may be live is not marked',
      "UPDATE deviation_files SET publish_state = 'pending' WHERE id = 'dated-stash-1'",
      /is marked as pending and should be unknown/,
    ],
    [
      'a live post is not marked',
      "UPDATE deviation_files SET publish_state = 'failed' WHERE id = 'live-1'",
      /is marked as failed and should be published/,
    ],
    [
      'a file lost its DeviantArt id',
      "UPDATE deviation_files SET da_deviation_id = NULL WHERE id = 'live-1'",
      /does not have the DeviantArt ids/,
    ],
    [
      'an automation is gone',
      "DELETE FROM automations WHERE id = 'evening'",
      /automations +\| evening +\| is gone/,
    ],
    [
      'an automation is off',
      "UPDATE automations SET enabled = false WHERE id = 'evening'",
      /enabled should be true but is false/,
    ],
    [
      'a practising automation is on',
      "UPDATE automations SET enabled = true WHERE id = 'practice'",
      /enabled should be false but is true/,
    ],
    [
      'a typed time changed',
      "UPDATE automation_schedule_rules SET time_of_day = '14:00' WHERE id = 'r-evening'",
      /r-evening +\| has changed/,
    ],
    [
      'the days of a rule changed',
      "UPDATE automation_schedule_rules SET days_of_week = NULL WHERE id = 'r-tall'",
      /days_of_week should be \["friday"\] but is null/,
    ],
    [
      'a daily time is missing',
      'DELETE FROM automation_schedule_rules WHERE id = (SELECT id FROM automation_schedule_rules WHERE daily_quota = 3 LIMIT 1)',
      /was 3 a day and is now 2 post\(s\)/,
    ],
    [
      'a daily number posts more',
      'UPDATE automation_schedule_rules SET deviations_per_interval = 5 WHERE daily_quota = 3',
      /was 3 a day and is now 15 post\(s\)/,
    ],
    [
      'there is a rule too many',
      "INSERT INTO automation_schedule_rules (id, automation_id, type, time_of_day) VALUES ('x', 'evening', 'fixed_time', '01:00')",
      /x +\| was not there before/,
    ],
    [
      'there is a daily time too many',
      "INSERT INTO automation_schedule_rules (id, automation_id, type, time_of_day, daily_quota) VALUES ('x', 'evening', 'fixed_time', '01:00', 3)",
      /no earlier rule explains/,
    ],
    [
      'a rule would run at once',
      "UPDATE automation_schedule_rules SET next_run_at = now() WHERE id = 'r-evening'",
      /has a next run already/,
    ],
    [
      'nobody is told',
      "UPDATE automations SET notice = NULL WHERE id = 'practice'",
      /has no notice/,
    ],
    [
      'a default value changed',
      "UPDATE automation_default_values SET value = '[]' WHERE id = 'v4'",
      /automation_default_values +\| v4/,
    ],
    [
      'a price changed',
      "UPDATE price_presets SET price = 1 WHERE id = 'p1'",
      /price_presets +\| p1 +\| has changed/,
    ],
    ['a sale is gone', "DELETE FROM sale_queue WHERE id = 's1'", /sale_queue +\| s1 +\| is gone/],
    [
      'a sale has another currency',
      "UPDATE sale_queue SET currency = 'USD' WHERE id = 's2'",
      /is in USD and its saved price in EUR/,
    ],
    [
      'a subscriber job changed',
      "UPDATE subscription_queue SET status = 'pending' WHERE id = 'q2'",
      /subscription_queue +\| q2 +\| has changed/,
    ],
    [
      'a login token changed',
      "UPDATE users SET refresh_token = 'x' WHERE id = 'u2'",
      /users +\| u2 +\| has changed/,
    ],
    ['a run is gone', "DELETE FROM generation_runs WHERE id = 'old-2'", /g-stock failed/],
    [
      'a failing generator goes on',
      'UPDATE generation_recipes SET paused_at = NULL',
      /should be paused/,
    ],
    [
      'a good generator is paused',
      'UPDATE generation_recipes SET paused_at = now()',
      /should not be paused/,
    ],
  ])('stops if %s', (_, damage, message) => {
    const database = copyOf('after', 'damaged');
    sql(database, damage);
    const { ok, out, err } = ops(database, ['post-check', '/tmp/before.jsonl']);
    expect(ok).toBe(false);
    expect(out).toMatch(message);
    expect(err).toMatch(/STOP: \d+ difference\(s\) that the update should not make/);
  });

  it('does not take a list that was cut off', () => {
    const list = must(ops('before', ['pre-check']));
    save('cut.jsonl', list.slice(0, list.length / 2));
    expect(ops('after', ['post-check', '/tmp/cut.jsonl']).err).toContain(
      'STOP: this is not a complete list'
    );
    expect(ops('after', ['post-check', '/tmp/missing.jsonl']).err).toContain('there is no list');
  });
});

describe('convert-times', () => {
  const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const rule =
    "SELECT id, time_of_day AS time, days_of_week AS days FROM automation_schedule_rules WHERE id LIKE 'r-%' ORDER BY id";
  const fields = (database: string) =>
    Object.fromEntries(rows(database, rule).map(({ id, time, days }) => [id, [time, days]]));

  it('shows the change first, and makes it once', () => {
    const database = copyOf('after', 'converting');
    const before = fields(database);
    const shown = must(ops(database, ['convert-times', 'UTC', 'Asia/Jakarta']));
    expect(shown).toMatch(
      /Evening set +\| On +\| 17:00 +\| Fri Sat +\| 00:00 +\| Sat Sun +\| next day +\| (Sat|Sun) \d\d \w{3} 00:00/
    );
    expect(shown).toMatch(
      /Every morning +\| On +\| 22:10 +\| Sun Wed +\| 05:10 +\| Mon Thu +\| next day/
    );
    expect(shown).toMatch(/mira +\| Daily gallery +\| 00:30/);
    expect(shown).toContain('Nothing was changed');
    expect(fields(database)).toEqual(before);

    const daily =
      'SELECT id, time_of_day, days_of_week FROM automation_schedule_rules WHERE daily_quota IS NOT NULL ORDER BY id';
    const dailyBefore = rows(database, daily);
    must(ops(database, ['convert-times', 'UTC', 'Asia/Jakarta', '--apply']));
    expect(fields(database)).toEqual({
      'r-evening': ['20:00', null],
      'r-hourly': [null, null],
      'r-full': [
        '06:30',
        ['tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'monday'],
      ],
      'r-hours': [null, ['monday']],
      'r-late': ['00:00', ['saturday', 'sunday']],
      'r-off': ['16:05', []],
      'r-practice': ['18:30', ['friday']],
      'r-tall': ['18:15', ['friday']],
      'r-weekend': ['23:00', ['saturday', 'sunday']],
    });
    expect(rows(database, daily)).toEqual(dailyBefore);
    expect(
      rows(
        database,
        "SELECT schedule_time, days_of_week FROM generation_recipes WHERE id = 'g-morning'"
      )
    ).toEqual([{ schedule_time: '05:10', days_of_week: ['monday', 'thursday'] }]);

    const again = ops(database, ['convert-times', 'UTC', 'Asia/Jakarta', '--apply']);
    expect(again.err).toContain('STOP: the times were converted already, from UTC to Asia/Jakarta');
    expect(fields(database)['r-evening']).toEqual(['20:00', null]);
    expect(ops(database, ['post-check', '/tmp/before.jsonl']).err).toContain(
      'have been converted since'
    );
  });

  it('keeps every moment, for every kind of weekday list and both ways across midnight', () => {
    const database = copyOf('after', 'moments');
    const lists = [
      null,
      'null',
      '[]',
      JSON.stringify(DAYS),
      '["monday"]',
      '["saturday", "sunday"]',
      '["sunday", "wednesday", "thursday"]',
    ];
    const now = new Date('2027-01-01T12:34:00Z');
    for (const [from, to] of [
      ['UTC', 'Asia/Jakarta'],
      ['Asia/Jakarta', 'UTC'],
      ['UTC', 'Pacific/Honolulu'],
      ['UTC', 'Asia/Kathmandu'],
      ['Pacific/Kiritimati', 'Pacific/Honolulu'],
    ]) {
      sql(
        database,
        `DROP SCHEMA IF EXISTS isekai_ops CASCADE; UPDATE users SET timezone = '${from}';
        DELETE FROM automation_schedule_rules;`
      );
      const typed = lists.flatMap((days, list) =>
        ['00:00', '06:59', '07:00', '9:59', '10:00', '13:00', '16:59', '17:00', '23:59'].map(
          (time) => ({ id: `${list} ${time}`, time, days })
        )
      );
      sql(
        database,
        `INSERT INTO automation_schedule_rules (id, automation_id, type, time_of_day, days_of_week, next_run_at, next_run_timezone) VALUES ${typed
          .map(
            ({ id, time, days }) =>
              `('${id}', 'evening', 'fixed_time', '${time}', ${days === null ? 'NULL' : `'${days}'`}, now(), 'UTC')`
          )
          .join(', ')}`
      );
      must(ops(database, ['convert-times', from, to, '--apply']));

      const stored = rows(database, 'SELECT * FROM automation_schedule_rules');
      expect(stored).toHaveLength(typed.length);
      for (const { id, time, days } of typed) {
        const row = stored.find((candidate) => candidate.id === id)!;
        expect(row).toMatchObject({ next_run_at: null, next_run_timezone: null });
        const old = { type: 'fixed_time', timeOfDay: time, daysOfWeek: JSON.parse(days ?? 'null') };
        const converted = {
          type: 'fixed_time',
          timeOfDay: row.time_of_day,
          daysOfWeek: row.days_of_week,
        };
        // The run of this morning is over: it is neither caught up nor done again
        let expected = runAfter(old, now, from);
        let actual = firstRun(converted, now, to, {
          at: new Date(now.getTime() - 60_000),
          timeZone: 'UTC',
        });
        for (let runs = 0; runs < 10; runs++) {
          expect(actual, `${from} to ${to}: ${id} ${days}`).toEqual(expected);
          expected = runAfter(old, expected!, from);
          actual = runAfter(converted, actual!, to);
        }
      }
    }
  });

  it('changes nothing at all if one time cannot be moved', () => {
    const stops = (change: string, args: string[], message: string) => {
      const database = copyOf('after', 'unreadable');
      sql(database, change);
      const before = fields(database);
      expect(ops(database, ['convert-times', ...args, '--apply']).err).toContain(message);
      expect(fields(database)).toEqual(before);
    };
    const usual = ['UTC', 'Asia/Jakarta'];
    stops(
      "UPDATE automation_schedule_rules SET time_of_day = '25:00' WHERE id = 'r-tall'",
      usual,
      'cannot be read: automation "Friday for Tall" (25:00'
    );
    stops(
      "UPDATE automation_schedule_rules SET days_of_week = '[\"Friday\"]' WHERE id = 'r-tall'",
      usual,
      'cannot be read'
    );
    stops(
      "UPDATE users SET timezone = 'Asia/Tokyo' WHERE id = 'u2'",
      usual,
      'were not in UTC: kenji (Asia/Tokyo)'
    );
    stops('', ['UTC', 'Jakarta'], 'this is not a time zone: Jakarta');
    stops('', ['UTC', 'Etc/UTC'], 'There is nothing to convert');
  });
});

describe('cancel-runs', () => {
  it('shows the runs, and cancels exactly those that are named', () => {
    const database = copyOf('after', 'cancelling');
    const statuses = () =>
      Object.fromEntries(
        rows(
          database,
          "SELECT id, status FROM generation_runs WHERE id LIKE 'run-%' ORDER BY id"
        ).map(({ id, status }) => [id, status])
      );
    expect(must(ops(database, ['cancel-runs']))).toMatch(
      /run-sent +\| submitted +\| mira +\| Keep in stock/
    );
    expect(statuses()).toMatchObject({ 'run-sent': 'submitted', 'run-wait-1': 'queued' });

    expect(ops(database, ['cancel-runs', 'run-sent', 'run-done']).err).toContain(
      'only 1 of these 2 runs are unfinished. None was cancelled'
    );
    expect(statuses()).toMatchObject({ 'run-sent': 'submitted', 'run-done': 'completed' });

    expect(must(ops(database, ['cancel-runs', 'run-sent', 'run-wait-1']))).toContain(
      'Still unfinished: 1'
    );
    expect(statuses()).toEqual({
      'run-done': 'completed',
      'run-late': 'timed_out',
      'run-sent': 'cancelled',
      'run-stop': 'cancelled',
      'run-wait-1': 'cancelled',
      'run-wait-2': 'queued',
    });
    expect(ops(database, ['cancel-runs', "x'; DROP TABLE users"]).ok).toBe(false);
  });
});

describe('rollback', () => {
  const post = (database: string, id: string) =>
    rows(database, `SELECT * FROM deviations WHERE id = '${id}'`)[0];
  const prepared = (database: string) => {
    copyOf('after', database);
    must(ops(database, ['convert-times', 'UTC', 'Asia/Jakarta', '--apply']));
    sql(database, readFileSync(join(__dirname, 'test/new-rows.sql'), 'utf8'));
    return database;
  };

  it('leaves everything as it is without --apply', () => {
    const database = prepared('tried');
    const schema = schemaOf(database);
    const posts = contentOf(database, 'deviations');
    expect(must(ops(database, ['rollback']))).toContain('Nothing was changed');
    expect(schemaOf(database)).toEqual(schema);
    expect(contentOf(database, 'deviations')).toEqual(posts);
  });

  it('gives the old version nothing that it would post twice', () => {
    const database = prepared('undone');
    must(ops(database, ['rollback', '--apply']));

    expect(post(database, 'n-live')).toMatchObject({
      status: 'published',
      deviation_id: 'DA-7',
      deviation_url: 'https://example.invalid/7',
    });
    expect(post(database, 'n-unknown')).toMatchObject({
      status: 'failed',
      scheduled_at: null,
      error_message: expect.stringContaining('may already be live'),
    });
    expect(post(database, 'n-part')).toMatchObject({
      status: 'failed',
      scheduled_at: null,
      error_message: expect.stringContaining('already on DeviantArt'),
    });
    expect(post(database, 'dated-stash')).toMatchObject({ status: 'failed', scheduled_at: null });
    // Waiting posts keep their time and all their tries, and nothing blocks them
    expect(post(database, 'planned')).toMatchObject({
      status: 'scheduled',
      actual_publish_at: '2027-01-05T12:31:00',
      retry_count: 0,
    });
    expect(post(database, 'sending')).toMatchObject({
      status: 'scheduled',
      execution_lock_id: null,
      retry_count: 0,
    });
    // With the id, the old version would publish the text from before the edit
    expect(post(database, 'n-edited')).toMatchObject({
      status: 'scheduled',
      stash_item_id: null,
      retry_count: 0,
    });
    expect(post(database, 'private')).toMatchObject({ status: 'draft', stash_item_id: 'st2' });
  });

  it('gives it times, sales and generators that it can work with', () => {
    const database = prepared('undone_more');
    must(ops(database, ['rollback', '--apply']));
    const rules: Record<string, Record<string, unknown>> = Object.fromEntries(
      rows(
        database,
        'SELECT id, type, time_of_day, days_of_week, daily_quota FROM automation_schedule_rules'
      ).map((row) => [row.id, row])
    );
    expect(rules['r-late']).toMatchObject({
      time_of_day: '17:00',
      days_of_week: ['friday', 'saturday'],
    });
    expect(rules['n-every']).toMatchObject({ time_of_day: '05:00', days_of_week: null });
    // 23:57 is never reached by a check every 5 minutes that forgets the time at midnight
    expect(rules['n-early']).toMatchObject({ time_of_day: '23:55', days_of_week: ['sunday'] });
    // 10:30, 15:30 and 20:30 in Jakarta
    expect(
      Object.values(rules)
        .filter((row) => !/^[rn]-/.test(String(row.id)))
        .map((row) => row.time_of_day)
    ).toEqual(expect.arrayContaining(['03:30', '08:30', '13:30']));
    expect(
      Object.values(rules).every((row) => row.daily_quota === null && row.type !== 'daily_quota')
    ).toBe(true);

    expect(
      rows(
        database,
        'SELECT s.id, s.price, s.status, p.currency, p.name FROM sale_queue s JOIN price_presets p ON p.id = s.price_preset_id ORDER BY s.id'
      )
    ).toEqual([
      { id: 'n-s1', price: 1234, status: 'pending', currency: 'USD', name: 'Typed price (USD)' },
      { id: 'n-s2', price: 999, status: 'pending', currency: 'GBP', name: 'Typed price (GBP)' },
      { id: 's1', price: 2500, status: 'pending', currency: 'USD', name: 'Standard' },
      { id: 's2', price: 3100, status: 'completed', currency: 'EUR', name: 'Range' },
    ]);
    expect(rows(database, 'SELECT id, enabled FROM generation_recipes ORDER BY id')).toEqual([
      { id: 'g-hand', enabled: true },
      { id: 'g-morning', enabled: true },
      { id: 'g-stock', enabled: false },
    ]);
    expect(
      rows(
        database,
        "SELECT id, workflow FROM generation_runs WHERE id IN ('old-1', 'run-done', 'run-wait-1') ORDER BY id"
      )
    ).toEqual([
      { id: 'old-1', workflow: {} },
      { id: 'run-done', workflow: { n: 2 } },
      { id: 'run-wait-1', workflow: { n: 1, node: {} } },
    ]);
    // Without the type the old version would think that this interval never ran
    expect(
      rows(
        database,
        "SELECT triggered_by_rule_type AS type FROM automation_execution_logs WHERE id = 'n-log'"
      )
    ).toEqual([{ type: 'fixed_interval' }]);
    expect(
      rows(
        database,
        "SELECT enabled, subscription_dry_run AS practice FROM automations WHERE id = 'practice'"
      )
    ).toEqual([{ enabled: false, practice: true }]);
  });

  it('asks about a pause and about the time zone', () => {
    const database = copyOf('after', 'paused');
    sql(database, "UPDATE users SET posting_paused_at = now() WHERE id = 'u1'");
    expect(ops(database, ['rollback', '--apply']).err).toContain('STOP: in which time zone');
    expect(ops(database, ['rollback', '--times-in', 'UTC', '--apply']).err).toContain(
      'STOP: posting is paused for mira'
    );
    must(ops(database, ['rollback', '--times-in', 'UTC', '--hold-paused', '--apply']));
    expect(post(database, 'planned')).toMatchObject({
      status: 'draft',
      scheduled_at: null,
      error_message: expect.stringContaining('2027-01-05 12:31 UTC'),
    });
    expect(post(database, 'planned-2')).toMatchObject({ status: 'scheduled' });
    expect(rows(database, 'SELECT id FROM automations WHERE enabled ORDER BY id')).toEqual([]);
    // Its private copy is not made, so its job does not wait for ever
    expect(rows(database, "SELECT status FROM subscription_queue WHERE id = 'q3'")).toEqual([
      { status: 'failed' },
    ]);
  });

  it('remembers after a second update what is on DeviantArt already', () => {
    const database = prepared('second');
    must(ops(database, ['rollback', '--apply']));
    sql(database, "UPDATE deviations SET status = 'draft' WHERE id = 'n-unknown'");
    migrate('new', database);
    expect(ops(database, ['reapply']).out).toContain('Nothing was changed');
    must(ops(database, ['reapply', '--apply']));
    expect(
      rows(
        database,
        "SELECT id, publish_state AS state, da_deviation_id AS da FROM deviation_files WHERE id LIKE 'nf-%' ORDER BY id"
      )
    ).toEqual([
      { id: 'nf-edited', state: 'pending', da: null },
      { id: 'nf-live', state: 'published', da: 'DA-7' },
      { id: 'nf-part-1', state: 'pending', da: null },
      { id: 'nf-part-2', state: 'published', da: 'DA-8' },
      { id: 'nf-part-3', state: 'pending', da: null },
      { id: 'nf-rejected', state: 'pending', da: null },
      { id: 'nf-unknown', state: 'unknown', da: null },
    ]);
    expect(post(database, 'n-unknown')).toMatchObject({ status: 'failed' });
    expect(post(database, 'n-rejected')).toMatchObject({ trashed_from: 'review' });
    expect(post(database, 'n-sold')).toMatchObject({ thumbnail_key: 'kept/n-sold.webp' });
    // An image that a post uses is never deleted
    expect(rows(database, 'SELECT storage_key FROM storage_deletions')).toEqual([
      { storage_key: 'images/gone.png' },
    ]);
    expect(ops(database, ['reapply', '--apply']).err).toContain('there is nothing to put back');
  });
});

describe('restore', () => {
  const restore = (...args: string[]) =>
    inPostgres([
      'sh',
      '-c',
      `PGDATABASE=before sh /tmp/ops/ops.sh restore ${args.join(' ')} < /tmp/small.dump`,
    ]);
  const exists = (database: string) =>
    sql('postgres', `SELECT count(*) FROM pg_database WHERE datname = '${database}'`) === '1';

  beforeEach(() => {
    must(inPostgres(['sh', '-c', 'pg_dump -U isekai -Fc before > /tmp/small.dump']));
  });

  it('never touches a database that is there', () => {
    const posts = contentOf('after', 'deviations');
    for (const database of ['after', 'before', 'postgres', 'template1']) {
      expect(restore(database).err, database).toContain('An existing database is never used');
    }
    expect(contentOf('after', 'deviations')).toEqual(posts);
    expect(restore("'x;y'").err).toContain('use only a-z');
  });

  it('does not fill the disk of the running database', () => {
    const list = must(ops('before', ['pre-check']));
    save('huge.jsonl', list.replace(/"database_size": \d+/, '"database_size": 900000000000000'));
    expect(restore('copy_huge', '/tmp/huge.jsonl').err).toContain('the disk has');
    expect(exists('copy_huge')).toBe(false);
  });

  it('finds a dump that is not the same as the list', () => {
    expect(must(restore('copy_ok', '/tmp/before.jsonl'))).toContain('The copy is complete');
    const database = copyOf('before', 'short');
    sql(database, "DELETE FROM templates WHERE id = 't2'");
    must(inPostgres(['sh', '-c', 'pg_dump -U isekai -Fc short > /tmp/small.dump']));
    const result = restore('copy_short', '/tmp/before.jsonl');
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/templates +\| gone +\| +1/);
  });

  it('removes what it made if the dump is broken', () => {
    must(
      inPostgres(['sh', '-c', 'pg_dump -U isekai -Fc before | head -c 20000 > /tmp/small.dump'])
    );
    expect(restore('copy_broken').err).toContain("'copy_broken' is removed again");
    expect(exists('copy_broken')).toBe(false);
  });
});

describe('clear-jobs', () => {
  const clear = (...args: string[]) =>
    run('docker', ['exec', '-i', redis, 'sh', '-s', '--', ...args], {
      input: readFileSync(join(__dirname, 'clear-jobs.sh')),
    });
  const cli = (...args: string[]) =>
    must(run('docker', ['exec', redis, 'redis-cli', ...args])).trim();

  it('removes the publish jobs and nothing else', async () => {
    for (const key of [
      'bull:deviation-publisher:deviation-1',
      'bull:deviation-publisher:deviation-2',
      'bull:deviation-publisher:delayed',
      'bull:storage-cleanup:1',
      'sess:abc',
    ]) {
      cli('set', key, 'x');
    }
    expect(must(clear())).toContain('Publish jobs, also finished ones: 2');
    expect(cli('dbsize')).toBe('5');

    must(run('docker', ['exec', '-d', redis, 'redis-cli', 'blpop', 'nothing', '5']));
    while (Number(cli('client', 'list').split('\n').length) < 2)
      await new Promise((done) => setTimeout(done, 50));
    expect(clear('--apply').err).toContain('other connection(s) to Redis');
    expect(cli('dbsize')).toBe('5');
    while (Number(cli('client', 'list').split('\n').length) > 1)
      await new Promise((done) => setTimeout(done, 200));

    expect(must(clear('--apply'))).toContain('Removed');
    expect(cli('keys', '*').split('\n').sort()).toEqual(['bull:storage-cleanup:1', 'sess:abc']);
    expect(must(clear('--apply'))).toContain('also finished ones: 0');
  });
});
