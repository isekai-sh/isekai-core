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
 * The routes around failed posts, posts that may be live and drafts staged for subscribers,
 * on a real Postgres. Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-backend exec vitest run may-be-live
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const queue = vi.hoisted(() => ({
  publishDeviationNow: vi.fn(),
  scheduleDeviation: vi.fn(),
  cancelScheduledDeviation: vi.fn(),
  queueStorageCleanup: vi.fn(),
}));
vi.mock('../queues/deviation-publisher.js', () => queue);
vi.mock('../queues/storage-cleanup.js', () => queue);
vi.mock('../queues/thumbnails.js', () => ({ queueThumbnailGenerationNonFatal: vi.fn() }));
vi.mock('../lib/upload-service.js', () => ({
  getPublicUrl: (key: string) => key,
  getStoredObject: async () => ({ contentLength: 1, contentType: 'image/png' }),
  isUploadKeyOf: () => true,
  validateFileSize: () => true,
  validateFileType: () => true,
}));
vi.mock('../lib/env.js', () => ({ env: { DRAFT_TRASH_RETENTION_DAYS: 7 } }));
vi.mock('../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../middleware/rate-limit.js', () => ({
  scheduleRateLimit: vi.fn(),
  batchRateLimit: vi.fn(),
}));

const LINK = 'https://www.deviantart.com/artist/art/Picture-123';

describe.skipIf(!databaseUrl)('posts that may be live and staged drafts', () => {
  let prisma: any;
  let routers: Record<string, any>;

  async function call(
    router: string,
    method: string,
    path: string,
    { params = {}, body = {}, query = {}, userId = 'artist' }: Record<string, any> = {}
  ) {
    const layer = routers[router].stack.find(
      (candidate: any) => candidate.route?.path === path && candidate.route.methods[method]
    );
    let code = 200;
    let response: any;
    const res = {
      status: (value: number) => ((code = value), res),
      json: (value: unknown) => ((response = value), res),
      send: () => res,
      set: () => res,
    };
    try {
      await layer.route.stack.at(-1).handle({ user: { id: userId }, params, body, query }, res);
    } catch (error: any) {
      if (!error.statusCode) throw error;
      return { code: error.statusCode, body: { error: error.message } as any };
    }
    return { code, body: response };
  }

  let count = 0;
  async function addPost(fields: object = {}, files: object[] = [{}]): Promise<string> {
    const id = `post-${++count}`;
    await prisma.deviation.create({
      data: {
        id,
        userId: 'artist',
        title: id,
        status: 'draft',
        uploadMode: files.length > 1 ? 'multiple' : 'single',
        ...fields,
        files: {
          create: files.map((file, index) => ({
            id: `${id}-${index + 1}`,
            originalFilename: 'a.png',
            storageKey: `${id}-${index + 1}`,
            storageUrl: 'x',
            mimeType: 'image/png',
            fileSize: 1,
            sortOrder: index,
            ...file,
          })),
        },
      },
    });
    return id;
  }
  const getPost = (id: string) =>
    prisma.deviation.findUnique({
      where: { id },
      include: { files: { orderBy: { sortOrder: 'asc' } }, subscriptionQueues: true },
    });
  const claim = async () =>
    (await call('subscriptions', 'get', '/next', { query: { clientId: 'browser' } })).body.item;

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    routers = {
      posts: (await import('./deviations.js')).deviationsRouter,
      dashboard: (await import('./dashboard.js')).dashboardRouter,
      curation: (await import('./curation.js')).curationRouter,
      uploads: (await import('./uploads.js')).uploadsRouter,
      subscriptions: (await import('./subscription-queue.js')).subscriptionQueueRouter,
    };
    for (const id of ['artist', 'other']) {
      await prisma.user.create({
        data: {
          id,
          deviantartId: id,
          username: id,
          accessToken: 'x',
          refreshToken: 'x',
          tokenExpiresAt: new Date(),
          refreshTokenExpiresAt: new Date(),
        },
      });
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await prisma.deviation.deleteMany({});
    await prisma.storageDeletion.deleteMany({});
  });

  afterAll(async () => {
    await prisma.deviation.deleteMany({});
    await prisma.user.deleteMany({});
    await prisma.$disconnect();
  });

  describe('a failed post', () => {
    const listIds = async (status: string, page = 1, limit = 20) =>
      (
        await call('posts', 'get', '/', { query: { status, page: `${page}`, limit: `${limit}` } })
      ).body.deviations.map((post: any) => post.id);

    it('is on the Failed page and in the count, not in curation, until it is retried', async () => {
      const id = await addPost({
        status: 'failed',
        errorMessage: 'HTTP 503',
        failedAt: new Date(),
      });
      const countFailed = async () =>
        (await call('dashboard', 'get', '/overview')).body.counts.failed;
      expect(await listIds('failed')).toEqual([id]);
      expect(await countFailed()).toBe(1);
      expect((await call('curation', 'get', '/')).body.total).toBe(0);

      const retried = await call('posts', 'post', '/:id/publish-now', { params: { id } });

      expect(retried.body).toMatchObject({ status: 'publishing', retryCount: 0 });
      expect(queue.publishDeviationNow).toHaveBeenCalledWith(id, 'artist', 'single');
      expect(await listIds('failed')).toEqual([]);
      expect(await countFailed()).toBe(0);
      expect(await listIds('scheduled,publishing,uploading')).toEqual([id]);
    });

    it('is listed by when it failed, without repeats across pages', async () => {
      const at = (minute: number) => ({
        status: 'failed',
        failedAt: new Date(2030, 0, 1, 0, minute),
      });
      const first = await addPost(at(1));
      const same = [await addPost(at(5)), await addPost(at(5)), await addPost(at(5))];
      const last = await addPost(at(9));
      await prisma.deviation.update({ where: { id: first }, data: { title: 'Edited later' } });

      const pages = [
        ...(await listIds('failed', 1, 2)),
        ...(await listIds('failed', 2, 2)),
        ...(await listIds('failed', 3, 2)),
      ];

      expect(pages[0]).toBe(last);
      expect(pages[4]).toBe(first);
      expect(new Set(pages)).toEqual(new Set([last, ...same, first]));
    });

    it('is either deleted or retried, not both', async () => {
      const id = await addPost({ status: 'failed' });

      const [deleted, retried] = await Promise.all([
        call('posts', 'post', '/batch-delete', { body: { deviationIds: [id] } }),
        call('posts', 'post', '/:id/publish-now', { params: { id } }),
      ]);

      const isDeleted = deleted.body.deletedCount === 1;
      expect(retried.code).toBe(isDeleted ? 409 : 200);
      expect(await getPost(id)).toEqual(
        isDeleted ? null : expect.objectContaining({ status: 'publishing' })
      );
      // The image and its five thumbnails
      expect(await prisma.storageDeletion.count()).toBe(isDeleted ? 6 : 0);
    });

    it('goes back to drafts', async () => {
      const id = await addPost({ status: 'failed', errorMessage: 'HTTP 503' });

      await call('posts', 'post', '/batch-return-to-draft', { body: { deviationIds: [id] } });

      expect(await getPost(id)).toMatchObject({ status: 'draft', errorMessage: null });
    });
  });

  it.each(['confirm-live', 'publish-again'])('hides %s from other accounts', async (answer) => {
    const id = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);

    const { code } = await call('posts', 'post', `/:id/${answer}`, {
      params: { id },
      body: { url: LINK },
      userId: 'other',
    });

    expect(code).toBe(404);
    expect((await getPost(id)).files[0].publishState).toBe('unknown');
  });

  it('accepts one of two answers given at the same time', async () => {
    const id = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);
    const request = { params: { id }, body: { url: LINK } };

    const results = await Promise.all([
      call('posts', 'post', '/:id/confirm-live', request),
      call('posts', 'post', '/:id/publish-again', request),
    ]);

    expect(results.map(({ code }) => code).sort()).toEqual([200, 409]);
    const post = await getPost(id);
    expect(queue.publishDeviationNow).toHaveBeenCalledTimes(post.status === 'published' ? 0 : 1);
  });

  it('saves a confirmed post and refuses its link for another one', async () => {
    const id = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);
    const again = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);

    const first = await call('posts', 'post', '/:id/confirm-live', {
      params: { id },
      body: { url: LINK },
    });
    const second = await call('posts', 'post', '/:id/confirm-live', {
      params: { id: again },
      body: { url: LINK },
    });

    expect(first.body).toMatchObject({ status: 'published', deviationUrl: LINK, mayBeLive: false });
    expect(second.code).toBe(409);
    expect((await getPost(again)).files[0].publishState).toBe('unknown');
  });

  it('does not publish a post whose file became uncertain after it was loaded', async () => {
    const id = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);
    const { publishPostNow, withFiles } = await import('../lib/deviation-actions.js');
    const loaded: any = await prisma.deviation.findUnique({ where: { id }, include: withFiles });
    loaded.files[0].publishState = 'pending';

    await expect(publishPostNow(loaded)).rejects.toMatchObject({ statusCode: 409 });
    expect(queue.publishDeviationNow).not.toHaveBeenCalled();
  });

  it.each(['unknown', 'started', 'published'])(
    'never offers the Sta.sh item of a draft with a %s file to subscribers',
    async (publishState) => {
      const staged = { stashItemId: '900', stashedAt: new Date() };
      const id = await addPost(staged, [{ stashItemId: '900', publishState }]);
      await addPost({}, [{ publishState }]); // Not staged yet

      const { body } = await call('subscriptions', 'post', '/fill', {
        body: { targetTierName: 'Gold', quantity: 5 },
      });
      expect(body.created).toBe(0);

      // Nor one that was queued before
      await prisma.subscriptionQueue.create({
        data: {
          userId: 'artist',
          deviationId: id,
          targetTierName: 'Gold',
          targetTierNames: ['Gold'],
          idempotencyKey: id,
        },
      });
      expect(await claim()).toBeNull();
    }
  );

  it('keeps a draft waiting for subscribers working after an edit', async () => {
    const id = await addPost({ stashItemId: '900', stashedAt: new Date() }, [
      { stashItemId: '900' },
    ]);
    const tier = { targetTierName: 'Gold', targetTierNames: ['Gold'] };
    const job = { userId: 'artist', deviationId: id, ...tier };
    await prisma.subscriptionQueue.createMany({
      data: [
        {
          ...job,
          idempotencyKey: 'dry',
          dryRun: true,
          status: 'completed',
          completedAt: new Date(),
          result: { stashUrl: 'https://www.deviantart.com/stash/0old' },
        },
        { ...job, idempotencyKey: 'live', dryRun: false },
      ],
    });

    const edit = await call('posts', 'patch', '/:id', { params: { id }, body: { title: 'New' } });

    expect(edit.code).toBe(200);
    const edited = await getPost(id);
    expect(edited).toMatchObject({ status: 'draft', stashItemId: '900' });
    expect(edited.files[0]).toMatchObject({ stashItemId: '900', stashOutdated: true });
    const jobs = Object.fromEntries(
      edited.subscriptionQueues.map((row: any) => [row.idempotencyKey, row])
    );
    expect(jobs.dry).toMatchObject({ status: 'pending', result: null, completedAt: null });
    expect(jobs.live).toMatchObject({ status: 'pending' });
    expect(await claim()).toBeNull(); // The old copy is still in Sta.sh

    // The publisher uploads it again
    await prisma.deviationFile.updateMany({
      where: { deviationId: id },
      data: { stashOutdated: false },
    });

    const dryRun = await claim();
    expect(dryRun).toMatchObject({ id: jobs.dry.id, dryRun: true });
    expect(dryRun.deviation).toMatchObject({ title: 'New', stashItemId: '900' });
    expect(await claim()).toBeNull(); // The live job waits for the dry run
    await call('subscriptions', 'post', '/:id/complete', {
      params: { id: jobs.dry.id },
      body: { clientId: 'browser', result: { selectedTierNames: ['Gold'] } },
    });

    expect(await claim()).toMatchObject({ id: jobs.live.id, dryRun: false });
    await call('subscriptions', 'post', '/:id/complete', {
      params: { id: jobs.live.id },
      body: {
        clientId: 'browser',
        result: { selectedTierNames: ['Gold'], submitted: true, leftStash: true },
      },
    });
    expect(await getPost(id)).toMatchObject({
      status: 'published',
      files: [{ publishState: 'published' }],
    });
  });

  it('puts a replaced image into the same Sta.sh item', async () => {
    const id = await addPost({ stashItemId: '900' }, [{ stashItemId: '900' }]);
    await call('uploads', 'delete', '/:fileId', { params: { fileId: `${id}-1` } });

    await prisma.storageDeletion.create({
      data: { storageKey: 'new', nextAttemptAt: new Date(Date.now() + 60_000) },
    });
    await call('uploads', 'post', '/complete', {
      body: {
        fileId: `${id}-new`,
        deviationId: id,
        storageKey: 'new',
        originalFilename: 'new.png',
        mimeType: 'image/png',
        fileSize: 1,
      },
    });

    expect(await getPost(id)).toMatchObject({
      stashItemId: '900',
      files: [{ id: `${id}-new`, stashItemId: '900', stashOutdated: true }],
    });
  });

  it('follows the first file when the order changes', async () => {
    const id = await addPost({ stashItemId: '900', uploadMode: 'single' }, [
      { stashItemId: '900' },
      {},
    ]);

    await call('posts', 'patch', '/:id/files/reorder', {
      params: { id },
      body: { fileIds: [`${id}-2`, `${id}-1`] },
    });

    expect((await getPost(id)).files).toMatchObject([
      { id: `${id}-2`, stashItemId: '900', stashOutdated: true },
      { id: `${id}-1`, stashItemId: null, stashOutdated: false },
    ]);
  });

  it('refuses to delete a file that may be live', async () => {
    const id = await addPost({ status: 'failed' }, [{ publishState: 'unknown' }, {}]);

    const { code } = await call('uploads', 'delete', '/:fileId', {
      params: { fileId: `${id}-1` },
    });

    expect(code).toBe(409);
    expect((await getPost(id)).files).toHaveLength(2);
  });
});
