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
 * When automations and generators run, minute by minute with a fixed clock, on a real Postgres.
 * Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-publisher exec vitest run schedules
 */
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeComfy } from '../../../../packages/shared/src/test-helpers/fake-comfy.js';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const queue = vi.hoisted(() => ({ add: async () => {} }));
vi.mock('../queues/deviation-publisher.js', () => ({ scheduleDeviation: () => queue.add() }));
vi.mock('../queues/generation.js', () => ({ queueGenerationRun: async () => {} }));

const MINUTE = 60_000;

describe.skipIf(!databaseUrl)('schedules', () => {
  let prisma: any;
  let publisher: typeof import('./auto-scheduler.js');
  let secondPublisher: typeof import('./auto-scheduler.js');
  let generators: typeof import('./generation-scheduler.js');
  let secondGenerators: typeof import('./generation-scheduler.js');

  const setClock = (time: string | number | Date) => vi.setSystemTime(new Date(time));
  const scan = () => publisher.runAutoSchedulerManually();

  /** Let the clock run and scan as the cron job does. */
  async function runUntil(end: string, everyMinutes = 1) {
    while (Date.now() < new Date(end).getTime()) {
      setClock(Date.now() + everyMinutes * MINUTE);
      await scan();
    }
  }

  async function addAutomation(rules: object[], fields: object = {}) {
    return prisma.automation.create({
      data: {
        userId: 'artist',
        name: 'Automation',
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMaxSeconds: 0,
        ...fields,
        scheduleRules: { create: rules },
      },
      include: { scheduleRules: { orderBy: { priority: 'asc' } } },
    });
  }

  async function addDrafts(count: number) {
    for (let index = 0; index < count; index++) {
      await prisma.deviation.create({
        data: {
          userId: 'artist',
          title: 'Draft',
          files: {
            create: {
              originalFilename: 'a.png',
              storageKey: 'a',
              storageUrl: 'a',
              mimeType: 'image/png',
              fileSize: 1,
            },
          },
        },
      });
    }
  }

  const scheduled = () => prisma.deviation.count({ where: { status: 'scheduled' } });
  const logs = () =>
    prisma.automationExecutionLog.findMany({ orderBy: [{ executedAt: 'asc' }, { ruleId: 'asc' }] });
  /** When runs took drafts, in UTC without the date. */
  const runTimes = async () =>
    (await logs())
      .filter((log: any) => log.scheduledCount > 0)
      .map((log: any) => log.executedAt.toISOString().slice(11, 16));
  const nextRun = async () =>
    (await prisma.automationScheduleRule.findFirst()).nextRunAt?.toISOString();

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockReturnValue();
    ({ prisma } = await import('../db/index.js'));
    publisher = await import('./auto-scheduler.js');
    generators = await import('./generation-scheduler.js');
    vi.resetModules();
    secondPublisher = await import('./auto-scheduler.js');
    secondGenerators = await import('./generation-scheduler.js');
  });

  beforeEach(async () => {
    process.env.TZ = 'Asia/Jakarta';
    queue.add = async () => {};
    setClock('2027-01-01T00:00:00Z'); // Friday, 07:00 WIB
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
    await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'artist',
        username: 'artist',
        timezone: 'Asia/Jakarta',
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
    await prisma.$disconnect();
    vi.useRealTimers();
  });

  describe('a rule', () => {
    it('runs at 23:58, also when the next scan is after midnight', async () => {
      await addDrafts(5);
      await addAutomation([{ type: 'fixed_time', timeOfDay: '23:58' }]);
      await scan();
      setClock('2027-01-01T16:55:00Z'); // 23:55
      await runUntil('2027-01-01T17:20:00Z', 5);

      expect(await runTimes()).toEqual(['17:00']);
      expect(await nextRun()).toBe('2027-01-02T16:58:00.000Z');
    });

    it('runs every hour on the hour for a day', async () => {
      await addDrafts(30);
      await addAutomation([{ type: 'fixed_interval', intervalMinutes: 60 }]);
      await scan();
      await runUntil('2027-01-02T00:00:00Z', 5);

      const hours = Array.from({ length: 24 }, (_, hour) => (hour + 1) % 24);
      expect(await runTimes()).toEqual(hours.map((hour) => `${String(hour).padStart(2, '0')}:00`));
      expect(await scheduled()).toBe(24);
    });

    it('is logged by itself when two run at once, and neither runs again', async () => {
      await addDrafts(10);
      const { scheduleRules } = await addAutomation([
        { type: 'fixed_time', timeOfDay: '08:00', deviationsPerInterval: 2, priority: 1 },
        { type: 'fixed_interval', intervalMinutes: 60, deviationsPerInterval: 3, priority: 2 },
      ]);
      await scan();
      await runUntil('2027-01-01T01:30:00Z');

      const counts = Object.fromEntries(
        (await logs()).map((log: any) => [log.ruleId, log.scheduledCount])
      );
      expect(counts).toEqual({ [scheduleRules[0].id]: 2, [scheduleRules[1].id]: 3 });
      expect(await logs()).toHaveLength(2);
    });

    it('counts a daily quota by rule', async () => {
      await addDrafts(20);
      const { scheduleRules } = await addAutomation([
        { type: 'daily_quota', dailyQuota: 2, priority: 1 },
        { type: 'daily_quota', dailyQuota: 3, priority: 2 },
      ]);
      await scan();
      await runUntil('2027-01-01T03:00:00Z');

      const taken = await prisma.automationExecutionLog.groupBy({
        by: ['ruleId'],
        _sum: { scheduledCount: true },
      });
      expect(new Map(taken.map((row: any) => [row.ruleId, row._sum.scheduledCount]))).toEqual(
        new Map([
          [scheduleRules[0].id, 2],
          [scheduleRules[1].id, 3],
        ])
      );
      // The next day starts at midnight in Jakarta
      setClock('2027-01-01T16:59:00Z');
      await scan();
      expect(await scheduled()).toBe(5);
      await runUntil('2027-01-01T18:00:00Z');
      expect(await scheduled()).toBe(10);
    });

    it('keeps its hour and runs once a day across a clock change', async () => {
      process.env.TZ = 'America/New_York';
      await prisma.user.updateMany({ data: { timezone: 'America/New_York' } });
      await addDrafts(10);
      await addAutomation([{ type: 'fixed_time', timeOfDay: '01:30' }]);
      setClock('2027-11-06T04:00:00Z');
      await scan();
      await runUntil('2027-11-08T12:00:00Z', 5);

      // 01:30 in summer time, the first 01:30 of the night of the change, 01:30 in winter time
      expect(await runTimes()).toEqual(['05:30', '05:30', '06:30']);
    });
  });

  describe('after downtime', () => {
    beforeEach(async () => {
      await addDrafts(10);
      await addAutomation([{ type: 'fixed_time', timeOfDay: '11:00' }]);
      await scan();
    });

    it('of 20 minutes, runs what was missed, once', async () => {
      setClock('2027-01-01T04:20:00Z'); // 11:20
      await scan();
      await runUntil('2027-01-01T05:00:00Z');
      expect(await runTimes()).toEqual(['04:20']);
    });

    it('of two days, runs only the time missed today', async () => {
      setClock('2027-01-03T05:00:00Z'); // 12:00
      await scan();
      await runUntil('2027-01-03T06:00:00Z');
      expect(await runTimes()).toEqual(['05:00']);
      expect(await nextRun()).toBe('2027-01-04T04:00:00.000Z');
    });

    it('of two days, runs nothing if the time of today is still to come', async () => {
      setClock('2027-01-03T03:00:00Z'); // 10:00
      await scan();
      expect(await scheduled()).toBe(0);
      expect(await logs()).toMatchObject([
        {
          scheduledCount: 0,
          errorMessage:
            'Skipped the run of Sat 2 Jan, 11:00 WIB, because it was missed on an earlier day.',
        },
      ]);
      await runUntil('2027-01-03T04:10:00Z');
      expect(await runTimes()).toEqual(['04:00']);
    });
  });

  describe('a planned time runs at most once', () => {
    it('with two publishers at the same moment', async () => {
      await addDrafts(40);
      await addAutomation([
        { type: 'fixed_time', timeOfDay: '08:00', deviationsPerInterval: 2 },
        { type: 'fixed_interval', intervalMinutes: 5 },
        { type: 'daily_quota', dailyQuota: 4 },
      ]);
      for (let minute = 0; minute <= 60; minute++) {
        setClock(Date.now() + MINUTE);
        await Promise.all([scan(), secondPublisher.runAutoSchedulerManually(), scan()]);
      }
      // 2 at 08:00, 12 every 5 minutes, 4 for the quota
      expect(await scheduled()).toBe(2 + 12 + 4);
      const occurrences = await prisma.automationScheduleOccurrence.findMany();
      expect(occurrences).toHaveLength((await logs()).length);
    });

    it('after a crash in the middle, which is not repeated but logged', async () => {
      await addDrafts(10);
      await addAutomation([
        { type: 'fixed_time', timeOfDay: '08:00', deviationsPerInterval: 3, priority: 1 },
        { type: 'fixed_time', timeOfDay: '08:00', deviationsPerInterval: 1, priority: 2 },
      ]);
      await scan();
      setClock('2027-01-01T01:00:00Z');
      // The process dies after it took the first draft: this call never comes back
      const died = new Promise<void>((resolve) => {
        queue.add = () => new Promise(() => resolve());
      });
      void scan();
      await died;
      queue.add = async () => {};
      expect(await scheduled()).toBe(1);

      for (let minute = 1; minute <= 10; minute++) {
        setClock(Date.now() + MINUTE);
        await secondPublisher.runAutoSchedulerManually();
      }
      // The second rule had not started, so it runs once the dead lock has expired
      expect(await scheduled()).toBe(2);
      const entries = await logs();
      expect(entries.map((log: any) => [log.scheduledCount, log.errorMessage])).toEqual([
        [1, 'This run was interrupted before it finished.'],
        [1, null],
      ]);
      expect(await prisma.automation.findFirst()).toMatchObject({ isExecuting: false });
    });
  });

  describe('the first plan after an upgrade', () => {
    it('runs nothing at once, keeps the hours and continues intervals', async () => {
      await addDrafts(20);
      const automation = await addAutomation([
        { type: 'fixed_time', timeOfDay: '11:00', priority: 1 },
        { type: 'fixed_interval', intervalMinutes: 60, priority: 2 },
        { type: 'daily_quota', dailyQuota: 3, priority: 3 },
      ]);
      const rules = automation.scheduleRules;
      // What the old version left behind: UTC times, and logs without the rule
      await prisma.automationScheduleOccurrence.create({
        data: { ruleId: rules[0].id, scheduledFor: new Date('2026-12-31T11:00:00Z') },
      });
      await prisma.automationExecutionLog.createMany({
        data: [
          { type: 'fixed_time', at: '2026-12-31T11:00:02Z', count: 1 },
          { type: 'fixed_interval', at: '2027-01-01T02:30:04Z', count: 1 },
          { type: 'daily_quota', at: '2027-01-01T00:10:00Z', count: 3 },
        ].map(({ type, at, count }) => ({
          automationId: automation.id,
          triggeredByRuleType: type,
          executedAt: new Date(at),
          scheduledCount: count,
        })),
      });

      setClock('2027-01-01T03:00:00Z'); // 10:00 WIB
      await scan();
      await scan();
      expect(await scheduled()).toBe(0);
      const planned = await prisma.automationScheduleRule.findMany({
        orderBy: { priority: 'asc' },
      });
      expect(
        planned.map((rule: any) => [rule.nextRunAt.toISOString(), rule.nextRunTimezone])
      ).toEqual([
        ['2027-01-01T04:00:00.000Z', 'Asia/Jakarta'], // 11:00 WIB
        ['2027-01-01T03:30:00.000Z', 'Asia/Jakarta'],
        ['2027-01-01T17:00:00.000Z', 'Asia/Jakarta'], // Has posted its 3 today
      ]);
    });
  });

  describe('when TZ changes', () => {
    it('keeps the typed hour and runs nothing at once', async () => {
      process.env.TZ = 'UTC';
      await addDrafts(10);
      await addAutomation([{ type: 'fixed_time', timeOfDay: '11:00' }]);
      await scan();
      await runUntil('2027-01-01T11:10:00Z', 5);
      expect(await runTimes()).toEqual(['11:00']);

      process.env.TZ = 'Asia/Jakarta';
      await scan();
      expect(await nextRun()).toBe('2027-01-02T04:00:00.000Z');
      await runUntil('2027-01-02T12:00:00Z', 5);
      expect(await runTimes()).toEqual(['11:00', '04:00']);
    });

    it('does not repeat a clock time that comes round again further west', async () => {
      process.env.TZ = 'UTC';
      await addDrafts(10);
      await addAutomation([{ type: 'fixed_time', timeOfDay: '11:00' }]);
      await scan();
      await runUntil('2027-01-01T11:10:00Z', 5);

      process.env.TZ = 'Asia/Jakarta';
      await scan();
      process.env.TZ = 'America/New_York';
      await runUntil('2027-01-02T17:00:00Z', 5);
      // 11:00 in New York is 16:00 UTC: not on 1 January, which has had its 11:00
      const ran = (await logs()).map((log: any) => log.executedAt.toISOString());
      expect(ran).toEqual(['2027-01-01T11:00:00.000Z', '2027-01-02T16:00:00.000Z']);
    });
  });

  it('stores times in UTC, whatever TZ is', async () => {
    const at = new Date('2027-01-01T20:15:30.123Z');
    setClock(at);
    const { id } = await addAutomation([
      { type: 'fixed_time', nextRunAt: at, nextRunTimezone: 'Asia/Jakarta' },
    ]);
    const [stored] = await prisma.$queryRaw`
      SELECT next_run_at::text AS planned, created_at::text AS created,
        next_run_at = ${at}::timestamp AS same
      FROM automation_schedule_rules WHERE automation_id = ${id}`;
    expect(stored).toEqual({
      planned: '2027-01-01 20:15:30.123',
      created: '2027-01-01 20:15:30.123',
      same: true,
    });
    const find = (nextRunAt: object) =>
      prisma.automationScheduleRule.count({ where: { nextRunAt } });
    expect(await find({ lte: at })).toBe(1);
    expect(await find({ lt: at })).toBe(0);
    expect((await prisma.automationScheduleRule.findFirst()).nextRunAt).toEqual(at);
  });

  describe('a scheduled generator', () => {
    const runs = () => prisma.generationRun.count();
    const check = () => generators.runGenerationScheduler();
    let comfy: Awaited<ReturnType<typeof startFakeComfy>>;

    afterEach(() => comfy.close());
    beforeEach(async () => {
      // Nothing is created while the server does not answer
      comfy = await startFakeComfy();
      await prisma.comfyConnection.create({
        data: { id: 'comfy', userId: 'artist', name: 'Comfy', baseUrl: comfy.url },
      });
      await prisma.generationRecipe.create({
        data: {
          id: 'recipe',
          userId: 'artist',
          connectionId: 'comfy',
          name: 'Nightly',
          enabled: true,
          workflow: {},
          workflowHash: 'hash',
          triggerMode: 'scheduled_batch',
          scheduledQuantity: 2,
          scheduleTime: '23:58',
          daysOfWeek: ['friday'],
        },
      });
      await check();
    });

    it('runs once at its time, also with two publishers', async () => {
      expect(await runs()).toBe(0);
      setClock('2027-01-01T17:01:00Z'); // 00:01 on Saturday
      await Promise.all([check(), secondGenerators.runGenerationScheduler()]);
      await prisma.generationRun.updateMany({ data: { status: 'completed' } });
      setClock('2027-01-01T17:03:00Z');
      await check();
      expect(await runs()).toBe(2);
      expect((await prisma.generationRecipe.findFirst()).nextRunAt).toEqual(
        new Date('2027-01-08T16:58:00Z')
      );
    });

    it('waits for the batch that is still active', async () => {
      await prisma.generationWorkflow.create({
        data: { userId: 'artist', workflowHash: 'hash', workflow: {} },
      });
      await prisma.generationRun.create({
        data: {
          userId: 'artist',
          recipeId: 'recipe',
          outputKey: 'manual',
          trigger: 'manual',
          workflowHash: 'hash',
          workflowVersion: 1,
          outputPolicy: 'manual_review',
        },
      });
      setClock('2027-01-01T16:58:00Z');
      await check();
      expect(await runs()).toBe(1);
      await prisma.generationRun.updateMany({ data: { status: 'completed' } });
      setClock('2027-01-01T16:59:30Z');
      await check();
      expect(await runs()).toBe(3);
    });
  });
});
