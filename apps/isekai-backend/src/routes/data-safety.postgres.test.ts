/**
 * No failure may lose an image whose record survives: every delete and upload route and the
 * removal of a member, on a real Postgres and Redis and a local stand-in for S3.
 *
 * Needs an empty, migrated database and an empty Redis database. Test files that share the
 * database must not run at the same time:
 *   INTEGRATION_DATABASE_URL=postgresql://... INTEGRATION_REDIS_URL=redis://localhost:6379/15 \
 *     pnpm --filter isekai-backend exec vitest run postgres --no-file-parallelism
 */
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeS3 } from '../../../../packages/shared/src/test-helpers/fake-s3.js';

const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL, INTEGRATION_REDIS_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL || !INTEGRATION_REDIS_URL) return false;
  process.env.DATABASE_URL = INTEGRATION_DATABASE_URL;
  process.env.REDIS_URL = INTEGRATION_REDIS_URL;
  return true;
});
vi.mock('../lib/env.js', () => ({ env: { COMFYUI_ALLOW_DIRECT_TO_DRAFT: true } }));
vi.mock('../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../middleware/rate-limit.js', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { scheduleRateLimit: pass, batchRateLimit: pass, comfyUIUploadLimiter: pass };
});
vi.mock('../queues/thumbnails.js', () => ({ queueThumbnailGenerationNonFatal: vi.fn() }));

const WIDTHS = [128, 256, 400, 800, 1200];
const keysOf = (key: string) => [
  key,
  ...WIDTHS.map((width) => `${key}.derivatives/thumb/v1/${width}.webp`),
];

describe.skipIf(!isConfigured)('data safety', () => {
  let s3: Awaited<ReturnType<typeof startFakeS3>>;
  let prisma: any;
  let routers: Record<string, any>;
  let publishQueue: any;
  let generationQueue: any;
  let sessionStore: any;
  let count = 0;

  async function call(
    router: string,
    method: string,
    path: string,
    { params = {}, body = {}, query = {}, userId = 'artist', file }: Record<string, any> = {}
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
    };
    const user = { id: userId };
    const req = { user, params, body, query, file, session: { userId }, sessionStore };
    try {
      await layer.route.stack.at(-1).handle(req, res);
    } catch (error: any) {
      return { code: error.statusCode ?? 500, body: { message: error.message } as any };
    }
    return { code, body: response };
  }

  async function addUser(id: string) {
    await prisma.user.create({
      data: {
        id,
        deviantartId: `da-${id}`,
        username: id,
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
      },
    });
    await prisma.instanceUser.create({
      data: { id: `member-${id}`, daUserId: `da-${id}`, daUsername: id },
    });
  }

  /** A post whose images are in storage. */
  async function addPost(fields: Record<string, any> = {}, files: object[] = [{}]) {
    const id = `post-${++count}`;
    const userId = fields.userId ?? 'artist';
    const keys = files.map((_, index) => `deviations/${userId}/${id}-${index + 1}.png`);
    await prisma.deviation.create({
      data: {
        id,
        title: id,
        userId,
        ...fields,
        files: {
          create: files.map((file, index) => ({
            id: `${id}-${index + 1}`,
            originalFilename: 'a.png',
            storageKey: keys[index],
            storageUrl: 'x',
            mimeType: 'image/png',
            fileSize: 4,
            sortOrder: index,
            variants: {
              create: {
                kind: 'thumbnail',
                version: 1,
                width: 400,
                height: 1,
                format: 'webp',
                storageKey: keysOf(keys[index])[3],
                fileSize: 1,
              },
            },
            ...file,
          })),
        },
      },
    });
    for (const key of keys) for (const stored of keysOf(key)) s3.put(stored);
    return { id, keys };
  }

  const queuedKeys = async () =>
    (await prisma.storageDeletion.findMany({ where: { nextAttemptAt: { lte: new Date() } } }))
      .map((row: any) => row.storageKey)
      .sort();
  const allKeys = (keys: string[]) => keys.flatMap(keysOf).sort();

  /** Make Postgres refuse to delete from a table, like a lost connection halfway through. */
  async function breakDeletes(table: string) {
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION fail_delete() RETURNS trigger AS 'BEGIN RAISE EXCEPTION ''broken''; END' LANGUAGE plpgsql`
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER broken BEFORE DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION fail_delete()`
    );
  }
  const repairDeletes = () =>
    prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS fail_delete() CASCADE');

  async function rowsPerTable(userId: string): Promise<Record<string, number>> {
    const tables = await prisma.$queryRaw`
      SELECT table_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY 1`;
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      const [row] = await prisma.$queryRawUnsafe(
        `SELECT count(*)::int AS rows FROM "${name}" WHERE "user_id" = $1`,
        userId
      );
      counts[name] = row.rows;
    }
    return counts;
  }

  beforeAll(async () => {
    s3 = await startFakeS3();
    Object.assign(process.env, s3.env, { SESSION_STORE: 'redis' });
    ({ prisma } = await import('../db/index.js'));
    routers = {
      posts: (await import('./deviations.js')).deviationsRouter,
      review: (await import('./review.js')).reviewRouter,
      uploads: (await import('./uploads.js')).uploadsRouter,
      comfyui: (await import('./comfyui.js')).comfyuiRouter,
      admin: (await import('./admin.js')).adminRouter,
    };
    publishQueue = (await import('../queues/deviation-publisher.js')).deviationPublisherQueue;
    generationQueue = (await import('../queues/generation.js')).generationQueue;
    sessionStore = await (await import('../lib/session-store.js')).createSessionStore();
  });

  async function clear() {
    await repairDeletes();
    await prisma.$executeRawUnsafe(
      'TRUNCATE users, deviations, instance_users, storage_deletions, automations CASCADE'
    );
    await publishQueue.obliterate({ force: true });
    await generationQueue.obliterate({ force: true });
  }

  beforeEach(async () => {
    await clear();
    s3.reset();
    await addUser('artist');
    await addUser('other');
  });
  afterEach(repairDeletes);

  afterAll(async () => {
    await clear();
    const redis = new Redis(process.env.INTEGRATION_REDIS_URL!);
    await redis.flushdb();
    await redis.quit();
    await publishQueue.close();
    await generationQueue.close();
    await prisma.$disconnect();
    await s3.close();
  });

  describe('deleting', () => {
    const DELETES: [string, string, (post: { id: string }) => ReturnType<typeof call>][] = [
      ['a post', 'draft', ({ id }) => call('posts', 'delete', '/:id', { params: { id } })],
      [
        'a scheduled post',
        'scheduled',
        ({ id }) => call('posts', 'delete', '/:id', { params: { id } }),
      ],
      [
        'posts in a batch',
        'draft',
        ({ id }) => call('posts', 'post', '/batch-delete', { body: { deviationIds: [id] } }),
      ],
      [
        'a file',
        'draft',
        ({ id }) => call('uploads', 'delete', '/:fileId', { params: { fileId: `${id}-1` } }),
      ],
      [
        'files in a batch',
        'draft',
        ({ id }) => call('uploads', 'post', '/batch-delete', { body: { fileIds: [`${id}-1`] } }),
      ],
      [
        'a rejected post',
        'review',
        ({ id }) => call('review', 'post', '/:id/reject', { params: { id } }),
      ],
      [
        'rejected posts in a batch',
        'review',
        ({ id }) => call('review', 'post', '/batch-reject', { body: { deviationIds: [id] } }),
      ],
    ];

    it.each(DELETES)('%s keeps all images if the database fails', async (_name, status, remove) => {
      const post = await addPost({ status });
      await breakDeletes('deviation_files');

      await remove(post);

      await repairDeletes();
      expect(await prisma.deviationFile.count({ where: { deviationId: post.id } })).toBe(1);
      expect(s3.deleted).toEqual([]);
      expect(await queuedKeys()).toEqual([]);
      expect(await prisma.deviation.findUnique({ where: { id: post.id } })).toMatchObject({
        executionLockId: null,
      });
    });

    it.each(DELETES)('%s leaves its objects to the publisher', async (_name, status, remove) => {
      const post = await addPost({ status });

      const { code } = await remove(post);

      expect(code).toBeLessThan(300);
      expect(await prisma.deviationFile.count()).toBe(0);
      expect(s3.deleted).toEqual([]);
      expect(await queuedKeys()).toEqual(allKeys(post.keys));
    });

    it.each(DELETES.filter(([, status]) => status !== 'review'))(
      '%s is refused while it is being published',
      async (_name, status, remove) => {
        const post = await addPost({
          status,
          executionLockId: 'worker',
          executionLockedAt: new Date(),
        });

        const { code, body } = await remove(post);

        expect(body.errors?.[0].error ?? body.message).toMatch(/being published right now/);
        expect(code).toBe(body.errors ? 200 : 409);
        expect(await prisma.deviationFile.count()).toBe(1);
        expect(s3.deleted).toEqual([]);
        expect(await queuedKeys()).toEqual([]);
      }
    );

    it('removes the job of a scheduled post, and only that one', async () => {
      const gone = await addPost({ status: 'scheduled' });
      const kept = await addPost({ status: 'scheduled' });
      for (const { id } of [gone, kept]) {
        await publishQueue.add('publish', {}, { jobId: `deviation-${id}`, delay: 1e6 });
      }

      await call('posts', 'delete', '/:id', { params: { id: gone.id } });

      expect(await publishQueue.getJob(`deviation-${gone.id}`)).toBeUndefined();
      expect(await publishQueue.getJob(`deviation-${kept.id}`)).toBeDefined();
    });

    it('either approves or rejects a post', async () => {
      const post = await addPost({ status: 'review' });

      await Promise.all([
        call('review', 'post', '/batch-approve', { body: { deviationIds: [post.id] } }),
        call('review', 'post', '/batch-reject', { body: { deviationIds: [post.id] } }),
      ]);

      const isKept = (await prisma.deviation.count({ where: { status: 'draft' } })) === 1;
      expect(await prisma.deviationFile.count()).toBe(isKept ? 1 : 0);
      expect(await queuedKeys()).toEqual(isKept ? [] : allKeys(post.keys));
    });
  });

  describe('removing a member', () => {
    const remove = (query = {}) =>
      call('admin', 'delete', '/team/:id', { params: { id: 'member-artist' }, query });

    /** A row in every table that belongs to a user. */
    async function fillAccount(userId: string) {
      const own = { userId };
      const post = await addPost({ ...own, status: 'scheduled' }, [{}, {}]);
      const sold = await addPost({ ...own, status: 'published' });
      const preset = await prisma.pricePreset.create({ data: { ...own, name: 'p', price: 1 } });
      const automation = await prisma.automation.create({
        data: {
          ...own,
          name: 'a',
          draftSelectionMethod: 'fifo',
          enabled: true,
          saleQueuePresetId: preset.id,
          scheduleRules: { create: { type: 'daily_quota' } },
          defaultValues: { create: { fieldName: 'title', value: 'x' } },
          executionLogs: { create: {} },
        },
      });
      await prisma.saleQueue.create({
        data: { ...own, deviationId: sold.id, pricePresetId: preset.id, price: 1 },
      });
      await prisma.subscriptionQueue.create({
        data: {
          ...own,
          deviationId: post.id,
          automationId: automation.id,
          targetTierName: 'Gold',
          targetTierNames: ['Gold'],
          idempotencyKey: userId,
        },
      });
      const connection = await prisma.comfyConnection.create({
        data: { ...own, name: 'c', baseUrl: 'http://x' },
      });
      const recipe = await prisma.generationRecipe.create({
        data: { ...own, connectionId: connection.id, name: 'r', workflow: {}, workflowHash: 'h' },
      });
      await prisma.generationWorkflow.create({
        data: { ...own, workflowHash: 'h', workflow: {} },
      });
      const run = await prisma.generationRun.create({
        data: {
          ...own,
          recipeId: recipe.id,
          outputKey: userId,
          trigger: 'manual',
          workflowHash: 'h',
          workflowVersion: 1,
          outputPolicy: 'manual_review',
        },
      });
      await prisma.deviation.update({
        where: { id: post.id },
        data: { generationRunId: run.id, automationId: automation.id },
      });
      await prisma.galleryCache.create({ data: { ...own, folderId: 'f', name: 'g' } });
      await prisma.browseCache.create({ data: { ...own, cacheKey: userId, responseData: '' } });
      const folder = await prisma.noteFolder.create({
        data: { ...own, folderId: 'f', lastUsername: 'x' },
      });
      const label = await prisma.noteLabel.create({ data: { ...own, name: 'l' } });
      await prisma.noteFolderLabel.create({
        data: { noteFolderId: folder.id, labelId: label.id },
      });
      await prisma.noteTemplate.create({ data: { ...own, name: 'n', body: '' } });
      await prisma.template.create({ data: { ...own, type: 'tag', name: 't', content: {} } });
      await prisma.apiKey.create({ data: { ...own, name: 'k', keyHash: userId, keyPrefix: 'k' } });
      await prisma.adminRole.create({ data: { ...own, role: 'support', grantedBy: 'x' } });
      const agentKey = await prisma.agentKey.create({
        data: {
          ...own,
          name: 'k',
          keyHash: userId,
          keyPrefix: 'k',
          expiresAt: new Date(Date.now() + 1e6),
          accounts: { create: own },
        },
      });
      await prisma.agentRequest.create({
        data: {
          ...own,
          keyId: agentKey.id,
          requestId: 'r',
          kind: 'publish_now',
          expiresAt: new Date(Date.now() + 1e6),
        },
      });
      await prisma.agentActivity.create({
        data: { keyId: agentKey.id, tool: 't', accounts: { create: own } },
      });

      await publishQueue.add('publish', {}, { jobId: `deviation-${post.id}`, delay: 1e6 });
      await generationQueue.add('dispatch', {}, { jobId: `generation-${run.id}`, delay: 1e6 });
      const session = { cookie: { originalMaxAge: 1e6 }, userId };
      await new Promise((resolve) => sessionStore.set(`session-${userId}`, session, resolve));
      return { keys: [...post.keys, ...sold.keys], postId: post.id, runId: run.id };
    }
    const getSession = (userId: string) =>
      new Promise((resolve) =>
        sessionStore.get(`session-${userId}`, (_error: unknown, session: unknown) =>
          resolve(session ?? null)
        )
      );

    it('removes data in every table, and nothing of another account', async () => {
      const member = await fillAccount('artist');
      const other = await fillAccount('other');
      const before = await rowsPerTable('artist');
      const otherBefore = await rowsPerTable('other');
      expect(Object.entries(before).filter(([, rows]) => rows === 0)).toEqual([]);

      const { code, body } = await remove();

      expect({ code, body }).toMatchObject({
        code: 200,
        body: { success: true, cleanup: { jobsCancelled: 2, filesQueued: 3 } },
      });
      expect(Object.values(await rowsPerTable('artist')).every((rows) => rows === 0)).toBe(true);
      expect(await prisma.user.findUnique({ where: { id: 'artist' } })).toBeNull();
      expect(await prisma.instanceUser.count()).toBe(1);
      expect(s3.deleted).toEqual([]);
      expect(await queuedKeys()).toEqual(allKeys(member.keys));
      expect(await publishQueue.getJob(`deviation-${member.postId}`)).toBeUndefined();
      expect(await generationQueue.getJob(`generation-${member.runId}`)).toBeUndefined();
      expect(await getSession('artist')).toBeNull();

      expect(await rowsPerTable('other')).toEqual(otherBefore);
      expect(await publishQueue.getJob(`deviation-${other.postId}`)).toBeDefined();
      expect(await generationQueue.getJob(`generation-${other.runId}`)).toBeDefined();
      expect(await getSession('other')).toMatchObject({ userId: 'other' });
      expect(await prisma.automation.count({ where: { enabled: true } })).toBe(1);
    });

    it("leaves nothing of the member in someone else's agent key", async () => {
      const key = await prisma.agentKey.create({
        data: {
          userId: 'other',
          name: 'k',
          keyHash: 'h',
          keyPrefix: 'k',
          expiresAt: new Date(Date.now() + 1e6),
          accounts: { create: [{ userId: 'artist' }, { userId: 'other' }] },
        },
      });
      const log = (tool: string, accounts: string[]) =>
        prisma.agentActivity.create({
          data: {
            keyId: key.id,
            tool,
            accounts: { create: accounts.map((userId) => ({ userId, postIds: [userId] })) },
          },
        });
      await log('only-artist', ['artist']);
      await log('both', ['artist', 'other']);
      await log('none', []);

      expect((await remove()).code).toBe(200);

      const left = await prisma.agentActivity.findMany({
        include: { accounts: true },
        orderBy: { tool: 'asc' },
      });
      expect(left.map((row: any) => [row.tool, row.accounts.map((a: any) => a.userId)])).toEqual([
        ['both', ['other']],
        ['none', []],
      ]);
      expect(await prisma.agentKeyAccount.findMany()).toMatchObject([{ userId: 'other' }]);
    });

    it.each(['users', 'comfy_connections', 'deviations', 'instance_users'])(
      'keeps the whole account and every image if deleting from %s fails',
      async (table) => {
        const { postId } = await fillAccount('artist');
        const before = await rowsPerTable('artist');
        const stored = s3.objects.size;
        await breakDeletes(table);

        expect((await remove()).code).toBe(500);

        await repairDeletes();
        expect(await rowsPerTable('artist')).toEqual(before);
        expect(s3.objects.size).toBe(stored);
        expect(await queuedKeys()).toEqual([]);
        expect(await publishQueue.getJob(`deviation-${postId}`)).toBeDefined();
        expect(await getSession('artist')).toMatchObject({ userId: 'artist' });

        expect((await remove()).code).toBe(200);
      }
    );

    it('is refused while a post is being published, with the reason', async () => {
      const { postId } = await fillAccount('artist');
      await prisma.deviation.update({
        where: { id: postId },
        data: { executionLockId: 'worker', executionLockedAt: new Date() },
      });
      const before = await rowsPerTable('artist');

      const { code, body } = await remove();

      expect(code).toBe(409);
      expect(body.message).toMatch(/1 post being published right now/);
      expect(await rowsPerTable('artist')).toEqual(before);
      expect(await publishQueue.getJob(`deviation-${postId}`)).toBeDefined();
      expect(s3.deleted).toEqual([]);
    });

    it('warns about posts that may already be live', async () => {
      await addPost({ status: 'failed' }, [{ publishState: 'unknown' }]);

      const team = (await call('admin', 'get', '/team')).body.users;
      expect(team.map((user: any) => [user.daUsername, user.mayBeLiveCount])).toEqual([
        ['artist', 1],
        ['other', 0],
      ]);
      const refused = await remove();
      expect(refused.code).toBe(409);
      expect(refused.body.message).toMatch(/1 post that may already be live/);
      expect(await prisma.deviationFile.count()).toBe(1);

      expect((await remove({ mayBeLive: 'true' })).code).toBe(200);
      expect(await prisma.deviationFile.count()).toBe(0);
    });

    it('ends the sessions of that member in the Postgres store too', async () => {
      const { createSessionStore, endUserSessions } = await import('../lib/session-store.js');
      process.env.SESSION_STORE = 'postgres';
      const store: any = await createSessionStore();
      process.env.SESSION_STORE = 'redis';
      const session = (userId: string) => ({ cookie: { originalMaxAge: 1e6 }, userId });
      for (const userId of ['artist', 'other']) {
        await new Promise((resolve) => store.set(`session-${userId}`, session(userId), resolve));
      }

      await endUserSessions(store, 'artist');

      const left = await prisma.$queryRaw`SELECT sid FROM "session"`;
      expect(left).toEqual([{ sid: 'session-other' }]);
      await prisma.$executeRawUnsafe('DROP TABLE "session"');
      store.close();
    });

    it('stops work that arrives at the same time', async () => {
      await fillAccount('artist');
      const create = () =>
        prisma.deviation
          .create({ data: { userId: 'artist', title: 'late' } })
          .then(() => 'created')
          .catch(() => 'refused');

      const [removed, ...late] = await Promise.all([
        remove(),
        ...Array.from({ length: 8 }, create),
      ]);

      expect(removed.code).toBe(200);
      expect(late).toHaveLength(8);
      expect(await prisma.deviation.count({ where: { userId: 'artist' } })).toBe(0);
    });
  });

  describe('uploading', () => {
    const upload = async (size = 4, userId = 'artist') => {
      const { body } = await call('uploads', 'post', '/presigned', {
        body: { filename: 'pic.png', contentType: 'image/png', fileSize: size },
        userId,
      });
      await fetch(body.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png' },
        body: Buffer.alloc(size),
      });
      return { fileId: body.fileId, storageKey: body.storageKey };
    };
    const complete = (deviationId: string, fields: object, userId = 'artist') =>
      call('uploads', 'post', '/complete', {
        body: {
          deviationId,
          originalFilename: 'pic.png',
          mimeType: 'image/png',
          fileSize: 4,
          ...fields,
        },
        userId,
      });
    const files = (deviationId: string) =>
      prisma.deviationFile.findMany({ where: { deviationId }, orderBy: { sortOrder: 'asc' } });

    it('attaches a file after the ones the post has', async () => {
      const post = await addPost({}, [{}, {}, {}]);
      await call('uploads', 'delete', '/:fileId', { params: { fileId: `${post.id}-1` } });
      const file = await upload();

      expect((await complete(post.id, { ...file, width: 10.4, duration: null })).code).toBe(200);

      expect((await files(post.id)).map((row: any) => [row.id, row.sortOrder])).toEqual([
        [`${post.id}-2`, 1],
        [`${post.id}-3`, 2],
        [file.fileId, 3],
      ]);
      expect(await prisma.storageDeletion.count({ where: { storageKey: file.storageKey } })).toBe(
        0
      );
    });

    it("refuses another user's post", async () => {
      const post = await addPost({ userId: 'other' }, []);
      expect((await complete(post.id, await upload())).code).toBe(404);
      expect(await files(post.id)).toEqual([]);
    });

    it("refuses another user's upload", async () => {
      const post = await addPost({}, []);
      expect((await complete(post.id, await upload(4, 'other'))).code).toBe(403);
      expect(await files(post.id)).toEqual([]);
    });

    it.each([
      ['is not in storage', (key: string) => s3.objects.delete(key), 409],
      ['has another size', (key: string) => s3.put(key, 9), 409],
      ['has another type', (key: string) => s3.put(key, 4, 'text/html'), 409],
      ['cannot be checked', () => (s3.state.mode = 'down'), 503],
    ])('refuses a file that %s', async (_name, change, code) => {
      const post = await addPost({}, []);
      const file = await upload();
      change(file.storageKey);

      expect((await complete(post.id, file)).code).toBe(code);
      expect(await files(post.id)).toEqual([]);
    });

    it.each([
      [{ status: 'published' }, 400],
      [{ status: 'trashed' }, 409],
      [{ status: 'scheduled', executionLockId: 'w', executionLockedAt: new Date() }, 409],
    ])('refuses a post that cannot be edited: %j', async (fields, code) => {
      const post = await addPost(fields, []);
      expect((await complete(post.id, await upload())).code).toBe(code);
      expect(await files(post.id)).toEqual([]);
    });

    it('refuses an upload that another file uses, or whose file was deleted', async () => {
      const [first, second] = [await addPost({}, []), await addPost({}, [])];
      const file = await upload();
      await complete(first.id, file);

      expect((await complete(second.id, { ...file, fileId: 'again' })).code).toBe(409);
      await call('uploads', 'delete', '/:fileId', { params: { fileId: file.fileId } });
      expect((await complete(second.id, { ...file, fileId: 'again' })).code).toBe(409);
      expect(await files(second.id)).toEqual([]);
    });

    it('adds a file once when it is completed twice at the same time', async () => {
      const post = await addPost({}, []);
      const file = await upload();

      const results = await Promise.all([complete(post.id, file), complete(post.id, file)]);

      expect(results.map(({ code }) => code)).toEqual([200, 200]);
      expect(await files(post.id)).toHaveLength(1);
    });

    it('gives files completed at the same time different places', async () => {
      const post = await addPost({}, []);
      const uploaded = await Promise.all(Array.from({ length: 6 }, () => upload()));

      const results = await Promise.all(uploaded.map((file) => complete(post.id, file)));

      expect(results.map(({ code }) => code)).toEqual(Array(6).fill(200));
      expect((await files(post.id)).map((row: any) => row.sortOrder)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it("does not reorder another post's file", async () => {
      const [mine, theirs] = [
        await addPost({}, [{}, {}]),
        await addPost({ userId: 'other' }, [{}, {}]),
      ];

      const { code } = await call('posts', 'patch', '/:id/files/reorder', {
        params: { id: mine.id },
        body: { fileIds: [`${mine.id}-2`, `${theirs.id}-2`, `${mine.id}-1`] },
      });

      expect(code).toBe(400);
      for (const post of [mine, theirs]) {
        expect((await files(post.id)).map((row: any) => row.id)).toEqual([
          `${post.id}-1`,
          `${post.id}-2`,
        ]);
      }
    });

    it('puts files that are left out of an order behind the others', async () => {
      const post = await addPost({}, [{}, {}, {}]);
      await call('posts', 'patch', '/:id/files/reorder', {
        params: { id: post.id },
        body: { fileIds: [`${post.id}-3`] },
      });
      expect((await files(post.id)).map((row: any) => row.id)).toEqual([
        `${post.id}-3`,
        `${post.id}-1`,
        `${post.id}-2`,
      ]);
    });

    describe('from ComfyUI', () => {
      const send = (body = {}) =>
        call('comfyui', 'post', '/upload', {
          body,
          file: {
            originalname: 'gen.png',
            mimetype: 'image/png',
            size: 4,
            buffer: Buffer.from('1234'),
          },
        });

      it('saves the post and keeps its image', async () => {
        expect((await send()).code).toBe(201);
        const [file] = await prisma.deviationFile.findMany();
        expect(s3.objects.has(file.storageKey)).toBe(true);
        expect(await prisma.storageDeletion.count()).toBe(0);
      });

      it('keeps the image if the post was saved but the answer got lost', async () => {
        const transaction = prisma.$transaction;
        prisma.$transaction = async (...args: unknown[]) => {
          await transaction.apply(prisma, args);
          throw new Error('Connection lost');
        };
        try {
          expect((await send()).code).toBe(500);
        } finally {
          prisma.$transaction = transaction;
        }

        const [file] = await prisma.deviationFile.findMany();
        expect(s3.objects.has(file.storageKey)).toBe(true);
        expect(await prisma.storageDeletion.count()).toBe(0);
      });

      it('has the image deleted if the post could not be saved', async () => {
        await prisma.user.delete({ where: { id: 'artist' } });

        expect((await send()).code).toBe(500);

        expect(await queuedKeys()).toEqual([...s3.objects.keys()]);
        expect(s3.objects.size).toBe(1);
      });

      it('saves an output once when it is sent twice at the same time', async () => {
        await prisma.comfyConnection.create({
          data: {
            id: 'c',
            userId: 'artist',
            name: 'c',
            baseUrl: 'x',
            recipes: {
              create: { id: 'r', userId: 'artist', name: 'r', workflow: {}, workflowHash: 'h' },
            },
          },
        });
        await prisma.generationWorkflow.create({
          data: { userId: 'artist', workflowHash: 'h', workflow: {} },
        });
        const generationRunId = '11111111-1111-4111-8111-111111111111';
        await prisma.generationRun.create({
          data: {
            id: generationRunId,
            userId: 'artist',
            recipeId: 'r',
            outputKey: 'out',
            trigger: 'manual',
            workflowHash: 'h',
            workflowVersion: 1,
            outputPolicy: 'manual_review',
          },
        });
        const body = { generationRunId, generationOutputKey: 'out' };

        const results = await Promise.all([send(body), send(body)]);

        expect(results.map(({ code }) => code).sort()).toEqual([200, 201]);
        expect(results[0].body.deviationId).toBe(results[1].body.deviationId);
        const [file, ...rest] = await prisma.deviationFile.findMany();
        expect(rest).toEqual([]);
        expect(await queuedKeys()).not.toContain(file.storageKey);
      });
    });
  });
});
