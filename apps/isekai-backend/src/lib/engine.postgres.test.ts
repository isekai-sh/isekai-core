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
 * What the app says will go out, pausing, and the jobs of the browser helper, on a real Postgres
 * with a fixed clock. That the publisher does the same is tested there, in engine.postgres.test.ts.
 * Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-backend exec vitest run lib/engine
 */
import type { PreviewInput } from '@isekai/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockRequest, createMockResponse } from '../test-helpers/express-mock.js';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) Object.assign(process.env, { DATABASE_URL: url, TZ: 'Asia/Jakarta' });
  return url;
});
const queue = vi.hoisted(() => ({ scheduleDeviation: vi.fn(), publishDeviationNow: vi.fn() }));
vi.mock('../queues/deviation-publisher.js', () => queue);
vi.mock('./upload-service.js', () => ({ getPublicUrl: (key: string) => key }));
vi.mock('./post-row.js', async (original) => ({
  ...(await original<object>()),
  postRowsByIds: async (_user: string, ids: string[]) =>
    ids.map((id) => ({ id, title: id, picture: `${id}.webp`, problem: null })),
}));
vi.mock('./env.js', () => ({ env: { DRAFT_TRASH_RETENTION_DAYS: 7 } }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const HOUR = 3_600_000;
const time = (day: number, clock: string) => new Date(`2027-01-0${day}T${clock}:00+07:00`);

describe.skipIf(!databaseUrl)('the engine in the API', { timeout: 30_000 }, () => {
  let prisma: any;
  let routers: Record<string, any>;
  let forecast: typeof import('./forecast.js');
  let pause: typeof import('./pause.js');
  let retry: typeof import('./post-actions.js').retryForSubscribers;

  /** Runs all handlers of the router for this address, as Express does. */
  async function call(router: string, method: string, path: string, request: object = {}) {
    const res = createMockResponse();
    const req = createMockRequest({ user: { id: 'artist' } as any, ...request });
    for (const layer of routers[router].stack) {
      if (!layer.route) await layer.handle(req, res, () => {});
      else if (layer.route.path === path && layer.route.methods[method]) {
        await layer.route.stack.at(-1).handle(req, res);
        return vi.mocked(res.json!).mock.calls[0]?.[0] as any;
      }
    }
    throw new Error(`No ${method} ${path}`);
  }

  async function addImage(id: string, fields: object = {}, file: object = {}) {
    await prisma.deviation.create({
      data: {
        id,
        userId: 'artist',
        title: id,
        createdAt: new Date(Date.now() - 1000 + (await prisma.deviation.count())),
        files: {
          create: {
            originalFilename: 'a.png',
            storageKey: 'a',
            storageUrl: 'a',
            mimeType: 'image/png',
            fileSize: 1,
            ...file,
          },
        },
        ...fields,
      },
    });
    return id;
  }
  const schedule = (id: string, at: Date, fields: object = {}) =>
    addImage(id, { status: 'scheduled', scheduledAt: at, actualPublishAt: at, ...fields });

  const rule = (timeOfDay: string | null, posts = 1, daysOfWeek?: string[]) => ({
    type: 'fixed_time',
    timeOfDay,
    deviationsPerInterval: posts,
    ...(daysOfWeek ? { daysOfWeek } : {}),
  });
  const addAutomation = (id: string, rules: object[], fields: object = {}) =>
    prisma.automation.create({
      data: {
        id,
        userId: 'artist',
        name: id,
        enabled: true,
        draftSelectionMethod: 'fifo',
        jitterMaxSeconds: 900,
        scheduleRules: { create: rules },
        ...fields,
      },
    });
  const TALL = {
    kind: 'subscription',
    subscriptionTierName: 'Tall',
    subscriptionTargetTierNames: ['Tall'],
  };
  const addJob = (postId: string, fields: object = {}) =>
    prisma.subscriptionQueue.create({
      data: {
        userId: 'artist',
        deviationId: postId,
        targetTierName: 'Tall',
        targetTierNames: ['Tall'],
        dryRun: true,
        idempotencyKey: `${postId} ${JSON.stringify(fields)}`,
        ...fields,
      },
    });
  const jobs = (postId: string) =>
    prisma.subscriptionQueue.findMany({
      where: { deviationId: postId },
      orderBy: { dryRun: 'desc' },
    });
  const getPost = (id: string) => prisma.deviation.findUnique({ where: { id } });
  const setArtist = (data: object) => prisma.user.update({ where: { id: 'artist' }, data });

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    ({ prisma } = await import('../db/index.js'));
    forecast = await import('./forecast.js');
    pause = await import('./pause.js');
    ({ retryForSubscribers: retry } = await import('./post-actions.js'));
    routers = {
      comingUp: (await import('../routes/coming-up.js')).comingUpRouter,
      pause: (await import('../routes/pause.js')).pauseRouter,
      subscriptions: (await import('../routes/subscription-queue.js')).subscriptionQueueRouter,
    };
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.setSystemTime(time(1, '07:00')); // Friday
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
    await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'artist',
        username: 'artist',
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
        helperLastSeenAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');
    await prisma.$disconnect();
    vi.useRealTimers();
  });

  describe('/coming-up', () => {
    const load = (query: object = {}) => call('comingUp', 'get', '/', { query });

    it('shows posts and planned runs in order, with what they will take', async () => {
      await schedule('evening', time(1, '20:00'));
      await schedule('late', time(1, '06:00'));
      for (const id of ['one', 'two', 'three']) await addImage(id);
      await addAutomation('daily', [rule('10:30', 2)]);
      await addAutomation('friday', [rule('11:00', 5, ['friday'])], TALL);

      const { items, ...rest } = await load({ days: 2 });
      expect(rest).toMatchObject({
        from: '2027-01-01',
        to: '2027-01-02',
        waitingForHelper: [],
        lasts: { left: 3, until: time(1, '11:00').toISOString() },
        pause: null,
      });
      expect(items).toEqual([
        {
          type: 'post',
          at: time(1, '06:00').toISOString(),
          post: expect.objectContaining({ id: 'late' }),
        },
        {
          type: 'run',
          at: time(1, '10:30').toISOString(),
          lateByUpTo: 15,
          automation: { id: 'daily', name: 'daily' },
          audience: null,
          wanted: 2,
          available: 2,
          takes: 'oldest',
          likely: [
            { id: 'one', title: 'one', picture: 'one.webp' },
            { id: 'two', title: 'two', picture: 'two.webp' },
          ],
          blocked: null,
        },
        expect.objectContaining({
          at: time(1, '11:00').toISOString(),
          audience: { tiers: ['Tall'] },
          wanted: 5,
          available: 1,
          likely: [expect.objectContaining({ id: 'three' })],
        }),
        expect.objectContaining({ type: 'post', at: time(1, '20:00').toISOString() }),
        expect.objectContaining({
          at: time(2, '10:30').toISOString(),
          available: 0,
          blocked: { reason: 'no_images', text: 'No images left by then', fix: 'add_images' },
        }),
      ]);
      // Another day has only its own
      expect((await load({ from: '2027-01-02', days: 1 })).items).toHaveLength(1);
    });

    it('moves held posts to when they will go out', async () => {
      await schedule('first', time(1, '08:00'));
      await schedule('second', time(1, '08:10'));
      await schedule('after', time(4, '12:00'));
      await pause.pausePosting('artist', time(3, '09:00'));
      const { items, pause: state } = await load();
      expect(items.map((item: any) => [item.post.id, item.at])).toEqual([
        ['first', time(3, '09:05').toISOString()],
        ['second', time(3, '09:35').toISOString()],
        ['after', time(4, '12:00').toISOString()],
      ]);
      expect(state).toMatchObject({ until: time(3, '09:00').toISOString(), waiting: 2 });
    });

    it('lists what waits for the browser helper, with the reason if it is stuck', async () => {
      await addImage('waits', { stashItemId: '1' });
      await addJob('waits');
      await addImage('explained', { stashItemId: '2' });
      await addJob('explained', { errorMessage: 'Needs a newer version' });
      await schedule('uploading', time(1, '07:00'), { stashOnly: true });
      await addJob('uploading');
      const reasons = async () => {
        const { waitingForHelper, items } = await load();
        expect(items).toEqual([]); // A private upload is not public
        return Object.fromEntries(
          waitingForHelper.map((post: any) => [post.id, post.problem?.text ?? null])
        );
      };
      expect(await reasons()).toEqual({
        waits: null,
        explained: 'Needs a newer version',
        uploading: null,
      });
      await setArtist({ helperLastSeenAt: new Date('2026-12-25T04:00:00Z') });
      expect((await reasons()).waits).toBe(
        'Your browser helper was last seen Fri 25 Dec 2026, 11:00 GMT+7.'
      );
      await setArtist({ helperLastSeenAt: null });
      expect((await reasons()).waits).toBe('Your browser helper has never connected.');
    });

    it('leaves out whole days at the end rather than more than 1,000 rows', async () => {
      await addAutomation('often', [
        { type: 'fixed_interval', intervalMinutes: 15, deviationsPerInterval: 1 },
      ]);
      const { items, to } = await load({ days: 31 });
      expect(items.length).toBeLessThanOrEqual(1000);
      expect(items.length).toBeGreaterThan(900);
      expect(
        items.at(-1).at <
          new Date(new Date(to + 'T00:00:00+07:00').getTime() + 24 * HOUR).toISOString()
      ).toBe(true);
    });

    it.each([{ days: 0 }, { days: 32 }, { from: 'today' }, { from: '2027-02-30' }])(
      'refuses %o',
      async (query) => {
        await expect(load(query)).rejects.toThrow();
      }
    );
  });

  it('tells Home what goes out after a pause, not the times that it skips', async () => {
    for (const id of ['a', 'b', 'c']) await addImage(id, { curatedAt: new Date() });
    await addAutomation('hourly', [
      { type: 'fixed_interval', intervalMinutes: 60, deviationsPerInterval: 1 },
    ]);
    await pause.pausePosting('artist', time(2, '09:00'));
    const { items } = await forecast.nextComingItems('artist', 3);
    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(item).toMatchObject({ type: 'run', blocked: null });
      expect(new Date((item as { at: string }).at).getTime()).toBeGreaterThanOrEqual(
        time(2, '09:00').getTime()
      );
    }
  });

  describe('/pause', () => {
    it('shows what it would do, pauses, and resumes with new times', async () => {
      await schedule('post', time(1, '08:00'));
      await schedule('copy', time(1, '07:30'), { stashOnly: true });
      const until = time(2, '09:00').toISOString();
      const planned = { until, waiting: 1, firstAt: time(2, '09:05').toISOString() };
      expect(await call('pause', 'get', '/', { query: { until } })).toMatchObject(planned);
      expect(await pause.getPause('artist')).toBeNull();

      expect(await call('pause', 'put', '/', { body: { until } })).toMatchObject(planned);
      vi.setSystemTime(time(1, '12:00'));
      // Another end keeps its start
      expect(await call('pause', 'put', '/', { body: { until: null } })).toMatchObject({
        since: time(1, '07:00').toISOString(),
        until: null,
        firstAt: time(1, '12:05').toISOString(),
      });
      expect(await call('pause', 'delete', '/')).toEqual({
        moved: [{ id: 'post', at: time(1, '12:05').toISOString() }],
      });
      expect(queue.scheduleDeviation.mock.calls.map(([id, , at]) => [id, at])).toEqual([
        ['copy', time(1, '12:01')],
        ['post', time(1, '12:05')],
      ]);
      expect(await call('pause', 'delete', '/')).toEqual({ moved: [] });
    });

    it.each(['2026-12-31T00:00:00Z', '2027-01-02', 'tomorrow'])(
      'refuses an end like %s',
      async (until) => {
        await expect(call('pause', 'put', '/', { body: { until } })).rejects.toThrow();
        expect(await pause.getPause('artist')).toBeNull();
      }
    );

    it('keeps the new times when the queue is down', async () => {
      await schedule('post', time(1, '08:00'));
      await pause.pausePosting('artist', null);
      vi.setSystemTime(time(1, '12:00'));
      vi.spyOn(console, 'error').mockReturnValue();
      queue.scheduleDeviation.mockRejectedValueOnce(new Error('Queue is down'));
      expect((await pause.resumePosting('artist')).moved).toHaveLength(1);
      expect((await getPost('post')).actualPublishAt).toEqual(time(1, '12:05'));
    });

    it('spaces out the overdue posts of a connected account, but not during a pause', async () => {
      await schedule('one', time(1, '05:00'));
      await schedule('two', time(1, '05:01'));
      await schedule('later', time(1, '09:00'));
      await pause.pausePosting('artist', null);
      expect((await pause.spaceOutOverdue('artist')).moved).toEqual([]);
      await setArtist({ postingPausedAt: null });
      expect((await pause.spaceOutOverdue('artist')).moved).toEqual([
        { id: 'one', at: time(1, '07:05').toISOString() },
        { id: 'two', at: time(1, '07:35').toISOString() },
      ]);
    });

    it('tells which times are taken', async () => {
      await schedule('post', time(1, '08:00'));
      await addAutomation('daily', [rule('10:30')]);
      expect(await forecast.takenTimes('artist', time(1, '07:00'), time(2, '07:00'))).toEqual([
        time(1, '08:00'),
        time(1, '10:30'),
      ]);
    });
  });

  describe('automations', () => {
    const status = async (id: string) => (await forecast.automationStatuses('artist')).get(id);

    it('say why they cannot post, or that they can post less', async () => {
      await addImage('image');
      await addAutomation('daily', [rule('10:30', 3)]);
      await addAutomation('friday', [rule('11:00', 5)], TALL);
      await addAutomation('empty', []);
      await addAutomation('off', [rule('10:30')], { enabled: false });
      expect(await status('daily')).toEqual({
        nextAt: time(1, '10:30').toISOString(),
        block: null,
        warning: 'Only 1 of 3 images left for Fri 1 Jan',
      });
      expect((await status('friday'))?.block).toEqual({
        reason: 'no_images',
        text: 'Ready images are used up before its turn on Fri 1 Jan',
        fix: 'add_images',
      });
      expect((await status('empty'))?.block).toMatchObject({ reason: 'no_times' });
      expect(await status('off')).toEqual({ nextAt: null, block: null, warning: null });
      expect(await forecast.countBlockedAutomations('artist')).toBe(2);

      await setArtist({ helperLastSeenAt: new Date('2026-12-25T04:00:00Z') });
      expect((await status('friday'))?.block).toMatchObject({
        reason: 'helper_silent',
        text: 'Browser helper not seen for 6 days',
      });

      await setArtist({ deviantArtAuthState: 'reauth_required' });
      expect((await status('daily'))?.block).toMatchObject({ reason: 'reconnect' });

      await setArtist({ deviantArtAuthState: 'active' });
      await pause.pausePosting('artist', time(2, '09:00'));
      expect(await status('daily')).toMatchObject({
        nextAt: time(2, '10:30').toISOString(),
        block: { reason: 'paused', text: 'Posting is paused until Sat 2 Jan, 09:00 GMT+7' },
      });
      // Somebody chose the pause, so it is no problem by itself
      expect(await forecast.countBlockedAutomations('artist')).toBe(1);
    });

    it('can be previewed before they are saved, beside the others', async () => {
      for (let index = 0; index < 5; index++) await addImage(`image-${index}`);
      await addAutomation('daily', [rule('10:30')], { sortOrder: 0 });
      const input: PreviewInput = {
        name: 'New',
        on: false,
        schedule: [{ posts: 2, times: ['10:30'], days: [] }],
        audience: { type: 'everyone' },
        takes: 'newest',
        lateByUpTo: 30,
        privateOnly: false,
        savedPriceId: null,
        fillIn: {},
        always: {},
      };
      const added = await forecast.previewAutomation('artist', input);
      expect(added.sharedWith).toBe(1);
      expect(added.runs).toHaveLength(8);
      expect(added.runs.slice(0, 3)).toMatchObject([
        {
          at: time(1, '10:30').toISOString(),
          lateByUpTo: 30,
          likely: [{ id: 'image-4' }, { id: 'image-3' }],
        },
        { at: time(2, '10:30').toISOString(), available: 1, likely: [{ id: 'image-2' }] },
        { at: time(3, '10:30').toISOString(), available: 0, blocked: { reason: 'no_images' } },
      ]);
      // As the saved one, it replaces it
      const changed = await forecast.previewAutomation('artist', { ...input, id: 'daily' });
      expect(changed.sharedWith).toBe(0);
      expect(changed.runs.map((run) => run.available).slice(0, 4)).toEqual([2, 2, 1, 0]);
      expect(await prisma.automation.count()).toBe(1);
      await expect(
        forecast.previewAutomation('artist', { ...input, id: 'unknown' })
      ).rejects.toMatchObject({ statusCode: 404 });
    });
  });

  describe('the browser helper', () => {
    const next = async (query: object = {}) =>
      (
        await call('subscriptions', 'get', '/next', {
          query: { clientId: 'browser', ...query },
          apiKeyAuth: { userId: 'artist' },
        })
      ).item;
    const finish = (id: string, result: object = {}) =>
      call('subscriptions', 'post', '/:id/complete', {
        params: { id },
        body: { clientId: 'browser', result: { selectedTierNames: ['Tall'], ...result } },
      });
    const staged = { stashItemId: '1', stashedAt: new Date(0) };
    const file = { stashItemId: '1' };

    it('is seen once a minute, and only with its key', async () => {
      const seen = async () => (await prisma.user.findFirst()).helperLastSeenAt;
      await setArtist({ helperLastSeenAt: null });
      await call('subscriptions', 'get', '/next', { query: { clientId: 'browser' } });
      expect(await seen()).toBeNull();
      await next();
      expect(await seen()).toEqual(time(1, '07:00'));
      vi.setSystemTime(time(1, '07:00').getTime() + 30_000);
      await next();
      expect(await seen()).toEqual(time(1, '07:00'));
      vi.setSystemTime(time(1, '07:02'));
      await next();
      expect(await seen()).toEqual(time(1, '07:02'));
    });

    it('gets nothing while posting is paused', async () => {
      await addImage('image', staged, file);
      await addJob('image');
      await pause.pausePosting('artist', null);
      expect(await next()).toBeNull();
      await pause.resumePosting('artist');
      expect(await next()).toMatchObject({ dryRun: true, deviation: { id: 'image' } });
    });

    it('checks first and then sends, and the run no longer waits for it', async () => {
      await addAutomation('friday', [], TALL);
      const run = await prisma.automationExecutionLog.create({
        data: { automationId: 'friday', outcome: 'done', reasonCode: 'waiting_for_check' },
      });
      await addImage('image', { ...staged, automationRunId: run.id }, file);
      await addJob('image', { automationId: 'friday' });
      await finish((await next()).id);
      expect(await getPost('image')).toMatchObject({ status: 'draft' });

      const live = await next();
      expect(live).toMatchObject({ dryRun: false });
      await finish(live.id, { submitted: true, leftStash: true });
      expect(await getPost('image')).toMatchObject({ status: 'published' });
      expect(await prisma.automationExecutionLog.findFirst()).toMatchObject({ reasonCode: null });
      expect(await next()).toBeNull();
    });

    it.each([
      ['is off', { enabled: false }],
      ['has other tiers', { subscriptionTargetTierNames: ['Grande', 'Tall'] }],
    ])('sends nothing when the automation %s by then', async (_name, change) => {
      await addAutomation('friday', [], TALL);
      await addImage('image', staged, file);
      await addJob('image', { automationId: 'friday' });
      const { id } = await next();
      await prisma.automation.updateMany({ data: change });
      await finish(id);
      expect(await jobs('image')).toMatchObject([{ status: 'completed', dryRun: true }]);
      expect(await next()).toBeNull();
    });

    it('explains jobs that it cannot finish', async () => {
      const gone = { status: 'processing', attempts: 3, lockedAt: time(1, '06:00') };
      await addImage('check', staged, file);
      await addJob('check', gone);
      await addImage('live', staged, file);
      await addJob('live', { status: 'completed' });
      await addJob('live', { ...gone, dryRun: false });
      await addImage('tiers', staged, file);
      await addJob('tiers', { requiresMultiTier: true, targetTierNames: ['Grande', 'Tall'] });
      expect(await next()).toBeNull();
      expect(await jobs('check')).toMatchObject([
        { status: 'failed', errorMessage: expect.stringContaining('stopped 3 times') },
      ]);
      expect((await jobs('live'))[1]).toMatchObject({
        status: 'needs_attention',
        errorMessage: expect.stringContaining('Look on DeviantArt'),
      });
      expect(await jobs('tiers')).toMatchObject([
        { status: 'pending', errorMessage: expect.stringContaining('newer version') },
      ]);
      expect(await next({ capabilities: 'subscription_multi_tier_v1' })).toMatchObject({
        deviation: { id: 'tiers' },
      });
    });

    it('sends an image again that failed, also without an automation', async () => {
      await addImage('image', staged, file);
      await addJob('image', { status: 'needs_attention', errorMessage: 'No button', attempts: 3 });
      await retry('artist', 'image');
      expect(queue.publishDeviationNow).not.toHaveBeenCalled();
      await finish((await next()).id);
      expect(await next()).toMatchObject({ dryRun: false });
    });

    it('uploads it again only privately when the private upload failed', async () => {
      await addImage('image', { status: 'failed', stashOnly: true });
      await addJob('image', { status: 'failed' });
      await retry('artist', 'image');
      expect(await getPost('image')).toMatchObject({ status: 'scheduled', stashOnly: true });
      expect(queue.publishDeviationNow).toHaveBeenCalledWith('image', 'artist', 'single');
      await expect(retry('artist', 'image')).rejects.toMatchObject({
        statusCode: 409,
      });
    });

    it('sends nothing again that may be live, is not there, or is paused', async () => {
      await addImage('live', staged, { publishState: 'unknown' });
      await addJob('live', { status: 'failed' });
      await expect(retry('artist', 'live')).rejects.toMatchObject({ statusCode: 409 });
      await expect(retry('artist', 'unknown')).rejects.toMatchObject({ statusCode: 404 });
      await addImage('image', staged, file);
      await addJob('image', { status: 'failed' });
      await pause.pausePosting('artist', null);
      await expect(retry('artist', 'image')).rejects.toMatchObject({ statusCode: 409 });
      expect(await jobs('image')).toMatchObject([{ status: 'failed' }]);
    });
  });
});
