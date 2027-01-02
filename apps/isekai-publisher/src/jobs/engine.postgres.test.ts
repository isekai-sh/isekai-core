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
 * What the app says will go out, against what the publisher does, on a real Postgres with a fixed
 * clock. Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-publisher exec vitest run engine
 */
import { endPause, forecast, planHeldPosts, savePause } from '@isekai/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addArtist,
  addAutomation,
  addImage,
  addJob,
  at,
  clearDatabase,
  every,
  forSubscribers,
} from '../test-helpers/postgres-artist.js';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
/** When each post is queued for. */
const queued = vi.hoisted(() => new Map<string, Date>());
vi.mock('../queues/deviation-publisher.js', () => ({
  scheduleDeviation: async (id: string, _user: string, time: Date) => void queued.set(id, time),
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WIB = 'Asia/Jakarta';

describe.skipIf(!databaseUrl)('the engine', { timeout: 60_000 }, () => {
  let prisma: any;
  let scan: () => Promise<void>;
  let secondScan: () => Promise<void>;

  const setClock = (time: string | number) => vi.setSystemTime(new Date(time));

  /** What the publisher does with posts whose time has come. */
  async function publishDuePosts() {
    const due = { status: 'scheduled', actualPublishAt: { lte: new Date() } };
    await prisma.$executeRaw`
      UPDATE deviations SET status = 'draft', stash_item_id = id, stashed_at = ${new Date()},
        stash_only = false, scheduled_at = NULL, actual_publish_at = NULL
      WHERE status = 'scheduled' AND stash_only AND actual_publish_at <= ${new Date()}`;
    await prisma.deviation.updateMany({
      where: due,
      data: { status: 'published', publishedAt: new Date() },
    });
  }

  async function runUntil(end: string | number, everyMinutes = 1) {
    while (Date.now() < new Date(end).getTime()) {
      setClock(Date.now() + everyMinutes * MINUTE);
      await scan();
      await publishDuePosts();
    }
  }

  /** What each run took, in order. */
  const history = () =>
    prisma.automationExecutionLog.findMany({
      orderBy: [{ plannedFor: 'asc' }, { automation: { sortOrder: 'asc' } }, { id: 'asc' }],
      include: { posts: { select: { id: true } } },
    });
  const statusOf = async (id: string) =>
    (await prisma.deviation.findUnique({ where: { id } })).status;
  const look = (days: number) =>
    forecast(prisma, 'artist', {
      now: new Date(),
      to: new Date(Date.now() + days * DAY),
      timeZone: WIB,
    });

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockReturnValue();
    ({ prisma } = await import('../db/index.js'));
    scan = (await import('./auto-scheduler.js')).runAutoScheduler;
    vi.resetModules();
    secondScan = (await import('./auto-scheduler.js')).runAutoScheduler;
  });

  beforeEach(async () => {
    process.env.TZ = WIB;
    setClock('2027-01-01T00:00:00Z'); // Friday, 07:00 GMT+7
    queued.clear();
    await clearDatabase(prisma);
    await addArtist(prisma);
  });

  afterAll(async () => {
    await clearDatabase(prisma);
    await prisma.$disconnect();
    vi.useRealTimers();
  });

  describe('the forecast', () => {
    /** Images of every kind, in an order that is not that of their ids. */
    async function addMixedImages(count: number) {
      for (let index = 0; index < count; index++) {
        const id = `image-${(index * 7919) % 1000}`;
        const notLookedAt = index % 4 === 0 ? { curationStatus: 'uncurated' } : {};
        const privateCopy = index % 9 === 1 ? { stashItemId: `s${index}` } : {};
        await addImage(prisma, id, {
          createdAt: new Date(Date.now() - ((index * 31) % count) * HOUR),
          ...notLookedAt,
          ...privateCopy,
        });
        if (index % 27 === 1) await addJob(prisma, id, { status: 'completed' });
        if (index % 27 === 10) await addJob(prisma, id, { status: 'failed' });
        if (index % 27 === 5) await addJob(prisma, id, { status: 'needs_attention' });
      }
    }

    async function expectSameAsPlanned(days: number) {
      await scan(); // Plans the first times
      const { runs } = await look(days);
      // A private copy belongs to another run once it goes to subscribers, so look after each step
      const images = new Map<string, Set<string>>();
      for (const end = Date.now() + days * DAY; Date.now() < end; ) {
        await runUntil(Date.now() + 5 * MINUTE, 5);
        const taken = await prisma.deviation.findMany({
          where: { automationRunId: { not: null } },
          select: { id: true, automationRunId: true },
        });
        for (const { id, automationRunId: run } of taken) {
          images.set(run, (images.get(run) ?? new Set()).add(id));
        }
      }

      const ran = (await history()).map((log: any) => ({
        at: log.plannedFor.toISOString(),
        automation: log.automationId,
        taken: log.scheduledCount,
        images: [...(images.get(log.id) ?? [])].sort(),
      }));
      const byTime = (list: any[]) =>
        list.map((run) => JSON.stringify(run)).sort((a, b) => (a < b ? -1 : 1));
      const planned = runs.map((run) => ({
        at: run.at.toISOString(),
        automation: run.automation.id,
        taken: run.available,
        images: [...run.likely].sort(),
      }));
      expect(planned.length).toBeGreaterThan(10);
      expect(byTime(planned)).toEqual(byTime(ran));
      return { planned, ran };
    }

    it('is what the publisher does over three days, until no image is left', async () => {
      await addMixedImages(70);
      await addAutomation(prisma, 'daily', [at('10:30'), at('15:30', 2), at('20:30')], {
        sortOrder: 1,
      });
      await addAutomation(prisma, 'newest', [every(120), at('15:30')], {
        sortOrder: 0,
        draftSelectionMethod: 'lifo',
        jitterMaxSeconds: 0,
      });
      await addAutomation(prisma, 'tall', [at('11:00', 5, ['friday', 'sunday']), at('15:30')], {
        sortOrder: 2,
        ...forSubscribers('Tall'),
      });
      await addAutomation(prisma, 'two-tiers', [at('12:00', 3)], {
        sortOrder: 3,
        draftSelectionMethod: 'lifo',
        ...forSubscribers('Tall', 'Grande'),
      });
      await addAutomation(prisma, 'private', [at('09:00', 2)], {
        sortOrder: 4,
        stashOnlyByDefault: true,
      });
      const { planned } = await expectSameAsPlanned(3);
      // The comparison is worth something only if all of it happened
      expect(planned.some((run) => run.taken === 0)).toBe(true);
      expect(planned.some((run) => run.automation === 'tall' && run.taken === 5)).toBe(true);
    });

    it('counts a random choice and names no image for it', async () => {
      for (let index = 0; index < 25; index++) await addImage(prisma, `image-${index}`);
      await addAutomation(prisma, 'random', [at('10:00', 2), at('14:00', 3), at('18:00', 4)], {
        draftSelectionMethod: 'random',
      });
      await addAutomation(prisma, 'daily', [at('12:00')]);
      await scan();
      const { runs, lasts } = await look(4);
      await runUntil(Date.now() + 4 * DAY, 30);
      const taken = (await history()).map((log: any) => log.scheduledCount);
      expect(runs.map((run) => run.available)).toEqual(taken);
      expect(taken.reduce((sum: number, count: number) => sum + count, 0)).toBe(25);
      const random = runs.filter((run) => run.automation.id === 'random');
      expect(random.every((run) => run.likely.length === 0)).toBe(true);
      // 10 a day: the third day is short at 18:00
      expect(lasts).toEqual({ left: 25, perDay: 10, until: new Date('2027-01-03T07:00:00Z') });
    });

    it('says how long the images last, and nothing if that is over 60 days', async () => {
      for (let index = 0; index < 61; index++) await addImage(prisma, `image-${index}`);
      await addAutomation(prisma, 'daily', [at('10:00')]);
      await scan();
      expect((await look(1)).lasts).toEqual({ left: 61, perDay: 1, until: null });
      await prisma.deviation.deleteMany({ where: { id: { in: ['image-1', 'image-2'] } } });
      expect((await look(1)).lasts?.until).toEqual(new Date('2027-03-01T03:00:00Z'));
    });

    it('skips the times of a pause and goes on after it', async () => {
      await addImage(prisma, 'image');
      await addAutomation(prisma, 'daily', [at('10:00')]);
      await scan();
      await savePause(prisma, 'artist', new Date('2027-01-02T12:00:00Z'), new Date());
      const { runs } = await look(4);
      expect(runs.map((run) => [run.skipped, run.likely])).toEqual([
        ['paused', []],
        ['paused', []],
        [null, ['image']],
        [null, []],
      ]);
      await runUntil(Date.now() + 4 * DAY, 30);
      expect(await history()).toMatchObject([
        { outcome: 'skipped', reasonCode: 'paused' },
        { outcome: 'skipped', reasonCode: 'paused' },
        { outcome: 'done', reasonCode: null, posts: [{ id: 'image' }] },
        { outcome: 'nothing', reasonCode: 'no_images' },
      ]);
    });
  });

  describe('a pause', () => {
    const schedule = (id: string, time: string) =>
      addImage(prisma, id, {
        status: 'scheduled',
        scheduledAt: new Date(time),
        actualPublishAt: new Date(time),
      });
    const times = async () =>
      (
        await prisma.deviation.findMany({
          where: { status: 'scheduled' },
          orderBy: { actualPublishAt: 'asc' },
        })
      ).map((post: any) => [post.id, post.actualPublishAt.toISOString().slice(5, 16)]);

    async function addHeldWeek() {
      await schedule('first', '2027-01-02T03:00:00Z');
      await schedule('close', '2027-01-02T03:10:00Z');
      await schedule('evening', '2027-01-02T13:10:00Z');
      await schedule('after', '2027-01-08T05:00:00Z');
      await addAutomation(prisma, 'daily', [at('10:00')]);
      await addImage(prisma, 'ready');
      await scan();
    }

    /** From 09:05 GMT\+7. 10:00 is taken by the automation and 12:00 by the post that stays. */
    const AFTER_A_WEEK = [
      ['first', '01-08T02:05'],
      ['close', '01-08T03:30'],
      ['after', '01-08T05:00'],
      ['evening', '01-08T13:30'],
    ];

    it('that ends by date sends nothing at once, also with two publishers', async () => {
      await addHeldWeek();
      await savePause(prisma, 'artist', new Date('2027-01-08T02:00:00Z'), new Date());
      const planned = await planHeldPosts(prisma, 'artist', new Date('2027-01-08T02:00:00Z'), {
        now: new Date(),
        timeZone: WIB,
      });
      setClock('2027-01-02T02:00:00Z');
      for (let hour = 0; hour < 6 * 24; hour++) {
        setClock(Date.now() + HOUR);
        if (Date.now() < Date.parse('2027-01-08T02:00:00Z')) await scan();
      }
      expect(queued.size).toBe(0);

      setClock('2027-01-08T02:00:02Z');
      await Promise.all([scan(), secondScan(), scan(), secondScan()]);
      expect(await times()).toEqual(AFTER_A_WEEK);
      expect(planned.map((post: any) => [post.id, post.at.toISOString().slice(5, 16)])).toEqual(
        AFTER_A_WEEK.filter(([id]) => id !== 'after')
      );
      expect([...queued.keys()].sort()).toEqual(['close', 'evening', 'first']);
      expect(await prisma.user.findFirst()).toMatchObject({
        postingPausedAt: null,
        postingPausedUntil: null,
      });
      // The automation waited for its next normal time
      expect(await statusOf('ready')).toBe('draft');
      await runUntil('2027-01-08T03:00:00Z');
      expect(await statusOf('ready')).toBe('published');
    });

    it('that is ended by hand does the same, and the second click changes nothing', async () => {
      await addHeldWeek();
      await savePause(prisma, 'artist', null, new Date());
      setClock('2027-01-08T02:00:40Z');
      const clock = { now: new Date(), timeZone: WIB };
      const results = await Promise.all([
        endPause(prisma, 'artist', clock),
        endPause(prisma, 'artist', clock),
      ]);
      expect(results.filter((result) => result === null)).toHaveLength(1);
      expect(await times()).toEqual(AFTER_A_WEEK);
    });

    it('logs a time that nobody had looked at when it ended, and does not run it', async () => {
      await addImage(prisma, 'image');
      await addAutomation(prisma, 'daily', [at('10:00')]);
      await scan();
      await savePause(prisma, 'artist', null, new Date());
      setClock('2027-01-01T03:00:30Z');
      await endPause(prisma, 'artist', { now: new Date(), timeZone: WIB });
      await runUntil('2027-01-01T05:00:00Z', 5);
      expect(await statusOf('image')).toBe('draft');
      expect(await history()).toMatchObject([{ outcome: 'skipped', reasonCode: 'paused' }]);
    });

    it('lets a time at its very end run', async () => {
      await addImage(prisma, 'image');
      await addAutomation(prisma, 'daily', [at('10:00')]);
      await scan();
      await savePause(prisma, 'artist', new Date('2027-01-01T03:00:00Z'), new Date());
      await runUntil('2027-01-01T03:01:00Z');
      expect(await statusOf('image')).toBe('published');
    });

    it('holds "Publish now" that has not started, and uploads private copies first', async () => {
      await addImage(prisma, 'now', {
        status: 'publishing',
        scheduledAt: new Date(),
        actualPublishAt: new Date(),
      });
      await addImage(prisma, 'copy', {
        status: 'scheduled',
        stashOnly: true,
        scheduledAt: new Date(),
        actualPublishAt: new Date(),
      });
      await savePause(prisma, 'artist', null, new Date());
      expect(await statusOf('now')).toBe('scheduled');
      const moved = await endPause(prisma, 'artist', { now: new Date(), timeZone: WIB });
      expect(moved).toMatchObject([
        { id: 'copy', at: new Date('2027-01-01T00:01:00Z'), isPrivate: true },
        { id: 'now', at: new Date('2027-01-01T00:05:00Z'), isPrivate: false },
      ]);
    });
  });

  describe('history', () => {
    it('gives one row to all times missed while the server was off, and runs the latest', async () => {
      for (let index = 0; index < 9; index++) await addImage(prisma, `image-${index}`);
      await addAutomation(
        prisma,
        'evening',
        ['18:00', '19:00', '20:00', '21:00'].map((time) => at(time))
      );
      await scan();
      setClock('2027-01-02T15:10:00Z'); // 22:10 the next day
      await scan();
      expect(await history()).toMatchObject([
        {
          outcome: 'missed',
          reasonCode: 'server_off',
          missedCount: 7,
          requestedCount: 7,
          plannedFor: new Date('2027-01-01T11:00:00Z'),
          plannedUntil: new Date('2027-01-02T13:00:00Z'),
        },
        { outcome: 'done', plannedFor: new Date('2027-01-02T14:00:00Z'), scheduledCount: 1 },
      ]);
      await runUntil('2027-01-02T17:30:00Z', 10);
      expect(await history()).toHaveLength(2);
    });

    it('logs the times of an account that has to be connected again', async () => {
      await addImage(prisma, 'image');
      await addAutomation(prisma, 'daily', [at('10:00')]);
      await scan();
      await prisma.user.updateMany({ data: { deviantArtAuthState: 'reauth_required' } });
      await runUntil('2027-01-01T04:00:00Z', 10);
      expect(await statusOf('image')).toBe('draft');
      expect(await history()).toMatchObject([{ outcome: 'skipped', reasonCode: 'reconnect' }]);
    });

    it('runs what somebody asked for, once, and links the images to it', async () => {
      for (let index = 0; index < 3; index++) await addImage(prisma, `image-${index}`);
      await addAutomation(prisma, 'daily', [at('22:00')]);
      await scan();
      const log = await prisma.automationExecutionLog.create({
        data: { automationId: 'daily', isManual: true, outcome: 'working', requestedCount: 2 },
      });
      await prisma.automation.updateMany({ data: { runNowPosts: 2, runNowLogId: log.id } });
      await Promise.all([scan(), secondScan()]);
      await scan();
      expect(await history()).toMatchObject([
        { id: log.id, outcome: 'done', isManual: true, scheduledCount: 2, posts: [{}, {}] },
      ]);
      expect(await prisma.automation.findFirst()).toMatchObject({ runNowPosts: null });
    });

    it('does not run it once posting is paused', async () => {
      await addImage(prisma, 'image');
      await addAutomation(prisma, 'daily', [at('22:00')]);
      await prisma.automation.updateMany({ data: { runNowPosts: 1 } });
      await savePause(prisma, 'artist', null, new Date());
      await scan();
      expect(await history()).toMatchObject([{ outcome: 'skipped', reasonCode: 'paused' }]);
      expect(await statusOf('image')).toBe('draft');
    });

    it.each([
      ['none', {}, 'no_images', 'No Ready images were left.'],
      [
        'some wait and the helper runs',
        { job: 'pending', seen: '2027-01-01T03:55:00Z' },
        'waiting_for_check',
        'No Ready images were left. 1 image from earlier runs still waits for your browser helper.',
      ],
      [
        'some wait and the helper is silent',
        { job: 'processing', seen: '2026-12-25T04:00:00Z' },
        'helper_silent',
        'No Ready images were left. 1 image from earlier runs still waits for your browser helper, which was last seen Fri 25 Dec 2026, 11:00 GMT+7.',
      ],
      [
        'some failed',
        { job: 'failed' },
        'no_images',
        'No Ready images were left. 1 image from earlier runs failed and waits for you.',
      ],
    ])('says why subscribers got nothing: %s', async (_name, world: any, code, text) => {
      await addAutomation(prisma, 'friday', [at('11:00', 5)], forSubscribers('Tall'));
      await prisma.user.updateMany({
        data: { helperLastSeenAt: world.seen ? new Date(world.seen) : null },
      });
      if (world.job) {
        await addImage(prisma, 'image', { stashItemId: '1' });
        await addJob(prisma, 'image', { status: world.job, automationId: 'friday' });
      }
      await scan();
      await runUntil('2027-01-01T04:00:00Z', 10);
      expect(await history()).toMatchObject([
        { outcome: 'nothing', reasonCode: code, errorMessage: text, requestedCount: 5 },
      ]);
    });
  });

  describe('images for subscribers', () => {
    const jobs = () =>
      prisma.subscriptionQueue.findMany({
        orderBy: { createdAt: 'asc' },
        select: { deviationId: true, dryRun: true, status: true },
      });

    it('goes on with the next image after one that failed', async () => {
      await addImage(prisma, 'broken', { createdAt: new Date(0), stashItemId: '1' });
      await addJob(prisma, 'broken', { status: 'failed' });
      await addImage(prisma, 'good', { createdAt: new Date(1) });
      await addAutomation(prisma, 'friday', [at('11:00')], forSubscribers('Tall'));
      // For everyone, images meant for subscribers are off limits too
      await addImage(prisma, 'not-uploaded', { createdAt: new Date(0) });
      await addJob(prisma, 'not-uploaded', { status: 'needs_attention' });
      await addAutomation(prisma, 'daily', [at('12:00')]);
      await scan();
      await runUntil('2027-01-01T05:00:00Z', 10);
      expect(await jobs()).toEqual([
        { deviationId: 'broken', dryRun: true, status: 'failed' },
        { deviationId: 'not-uploaded', dryRun: true, status: 'needs_attention' },
        { deviationId: 'good', dryRun: true, status: 'pending' },
      ]);
      expect(await statusOf('not-uploaded')).toBe('draft');
    });

    it('sends a checked copy without checking it again, and restarts a check it has had', async () => {
      await addImage(prisma, 'checked', { stashItemId: '1' });
      await addJob(prisma, 'checked', { status: 'completed' });
      await addImage(prisma, 'other-tier', { stashItemId: '2' });
      await addJob(prisma, 'other-tier', {
        status: 'completed',
        targetTierName: 'Grande',
        targetTierNames: ['Grande'],
      });
      await addAutomation(prisma, 'friday', [at('11:00', 2)], forSubscribers('Tall'));
      await scan();
      await runUntil('2027-01-01T04:00:00Z', 10);
      const open = (await jobs()).filter((job: any) => job.status === 'pending');
      expect(open).toEqual([
        { deviationId: 'checked', dryRun: false, status: 'pending' },
        { deviationId: 'other-tier', dryRun: true, status: 'pending' },
      ]);
    });

    it('takes each image once with two publishers', async () => {
      for (let index = 0; index < 12; index++) {
        await addImage(prisma, `image-${index}`, index % 2 ? { stashItemId: `${index}` } : {});
      }
      await addAutomation(prisma, 'tall', [at('11:00', 5)], forSubscribers('Tall'));
      await addAutomation(prisma, 'grande', [at('11:00', 5)], forSubscribers('Grande'));
      await scan();
      setClock('2027-01-01T04:00:00Z');
      await Promise.all([scan(), secondScan(), scan(), secondScan()]);
      const taken = (await jobs()).map((job: any) => job.deviationId);
      expect(taken).toHaveLength(10);
      expect(new Set(taken).size).toBe(10);
    });
  });

  it('stops in the middle of a run when posting is paused', async () => {
    for (let index = 0; index < 4; index++) await addImage(prisma, `image-${index}`);
    await addAutomation(prisma, 'daily', [at('10:00', 4)]);
    await scan();
    setClock('2027-01-01T03:00:00Z');
    const set = queued.set.bind(queued);
    queued.set = (id, time) => {
      queued.set = set;
      void savePause(prisma, 'artist', null, new Date());
      return set(id, time);
    };
    await scan();
    const [log] = await history();
    const scheduled = await prisma.deviation.count({ where: { status: 'scheduled' } });
    expect(log).toMatchObject({ scheduledCount: scheduled, reasonCode: 'paused' });
    expect(scheduled).toBeLessThan(4);
  });
});
