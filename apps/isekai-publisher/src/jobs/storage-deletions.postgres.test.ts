/**
 * The jobs that delete stored objects, on a real Postgres and a local stand-in for S3.
 * Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-publisher exec vitest run postgres
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeS3 } from '../../../../packages/shared/src/test-helpers/fake-s3.js';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) Object.assign(process.env, { DATABASE_URL: url, REDIS_URL: 'redis://localhost:1' });
  return url;
});

const processors = vi.hoisted(() => ({}) as Record<string, (job: any) => Promise<any>>);
vi.mock('bullmq', () => ({
  Queue: class {
    on() {}
  },
  Worker: class {
    constructor(name: string, processor: (job: any) => Promise<any>) {
      processors[name] = processor;
    }
    on() {}
  },
}));
vi.mock('ioredis', () => ({
  Redis: class {
    on() {}
  },
}));

const MINUTE = 60_000;
const KEY = 'deviations/artist/pic.png';

describe.skipIf(!databaseUrl)('deleting stored objects', () => {
  let s3: Awaited<ReturnType<typeof startFakeS3>>;
  let prisma: any;
  let shared: typeof import('@isekai/shared/storage');
  let job: typeof import('./storage-deletions.js');
  let secondWorker: typeof import('./storage-deletions.js');

  const rows = () => prisma.storageDeletion.findMany({ orderBy: { storageKey: 'asc' } });
  const queue = async (...keys: string[]) => {
    for (const key of keys) s3.put(key);
    await shared.queueStorageDeletions(prisma, keys);
  };
  const makeDue = () =>
    prisma.storageDeletion.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } });
  const addPost = async (
    id: string,
    fields: object,
    storageKey = KEY,
    publishState = 'pending'
  ) => {
    s3.put(storageKey);
    await prisma.deviation.create({
      data: {
        id,
        userId: 'artist',
        title: id,
        ...fields,
        files: {
          create: {
            id,
            originalFilename: 'pic.png',
            storageKey,
            storageUrl: 'x',
            mimeType: 'image/png',
            fileSize: 4,
            publishState,
          },
        },
      },
    });
  };

  beforeAll(async () => {
    s3 = await startFakeS3();
    Object.assign(process.env, s3.env);
    ({ prisma } = await import('../db/index.js'));
    shared = await import('@isekai/shared/storage');
    job = await import('./storage-deletions.js');
    await import('../queues/storage-cleanup.js');
    await import('../queues/trash-purge.js');
    vi.resetModules();
    secondWorker = await import('./storage-deletions.js');
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, storage_deletions CASCADE');
    await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'artist',
        username: 'artist',
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
      },
    });
    s3.reset();
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users, deviations, storage_deletions CASCADE');
    await prisma.$disconnect();
    await s3.close();
  });

  it('deletes the objects, then their rows', async () => {
    const keys = Array.from({ length: 35 }, (_, index) => `key-${index}`);
    await queue(...keys);

    expect(await job.drainStorageDeletions()).toBe(35);

    expect(s3.objects.size).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it('counts an object that is already missing as deleted', async () => {
    await shared.queueStorageDeletions(prisma, ['missing']);
    await job.drainStorageDeletions();
    expect(await rows()).toEqual([]);
  });

  it('survives a storage outage with growing waits, and finishes afterwards', async () => {
    await queue(KEY);
    s3.state.mode = 'down';

    const waits: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      await makeDue();
      const before = Date.now();
      await job.drainStorageDeletions();
      const [row] = await rows();
      expect(row).toMatchObject({ attempts: attempt, lastError: expect.any(String) });
      waits.push((row.nextAttemptAt.getTime() - before) / MINUTE);
    }
    for (const [index, minutes] of [1, 2, 4].entries()) {
      expect(waits[index]).toBeGreaterThanOrEqual(minutes);
      expect(waits[index]).toBeLessThan(minutes + 0.5);
    }

    await job.drainStorageDeletions(); // Not due yet
    expect((await rows())[0].attempts).toBe(3);

    s3.state.mode = 'up';
    await makeDue();
    await job.drainStorageDeletions();
    expect(await rows()).toEqual([]);
    expect(s3.objects.size).toBe(0);
  });

  it('stops a run when storage is down instead of trying everything', async () => {
    await queue(...Array.from({ length: 35 }, (_, index) => `key-${index}`));
    s3.state.mode = 'down';
    await job.drainStorageDeletions();
    expect((await rows()).filter((row: any) => row.attempts > 0)).toHaveLength(10);
  });

  it('never deletes the same object twice when two workers run', async () => {
    const keys = Array.from({ length: 40 }, (_, index) => `key-${index}`);
    await queue(...keys);

    await Promise.all([job.drainStorageDeletions(), secondWorker.drainStorageDeletions()]);

    expect([...s3.deleted].sort()).toEqual([...keys].sort());
    expect(await rows()).toEqual([]);
  });

  it('looks again at an object that was queued once more while it was being deleted', async () => {
    await queue(KEY);
    s3.hooks.onDelete = () => shared.queueStorageDeletions(prisma, [KEY]);
    await job.drainStorageDeletions();
    expect(await rows()).toHaveLength(1);
  });

  it('keeps an object and its thumbnails while another file uses it', async () => {
    const thumbnail = shared.generateThumbnailStorageKey(KEY, 400);
    await addPost('first', {});
    await addPost('second', {});
    s3.put(thumbnail);

    await prisma.$transaction((tx: any) => shared.deletePosts(tx, { id: 'first' }));
    await job.drainStorageDeletions();
    expect([...s3.objects.keys()].sort()).toEqual([KEY, thumbnail]);
    expect(await rows()).toEqual([]);

    await prisma.$transaction((tx: any) => shared.deletePosts(tx, { id: 'second' }));
    await job.drainStorageDeletions();
    expect(s3.objects.size).toBe(0);
  });

  it('deletes an upload that nobody finished, but not before its time', async () => {
    s3.put(KEY);
    await shared.reserveUpload(prisma, KEY, MINUTE);
    await job.drainStorageDeletions();
    expect(s3.objects.size).toBe(1);

    await makeDue();
    expect(await prisma.$transaction((tx: any) => shared.claimUpload(tx, KEY))).toBe(false);
    await job.drainStorageDeletions();
    expect(s3.objects.size).toBe(0);
  });

  it('keeps reporting a row that always fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await queue(KEY);
    await prisma.storageDeletion.updateMany({ data: { attempts: 400 } });
    s3.state.mode = 'down';

    const before = Date.now();
    await job.drainStorageDeletions();

    const [row] = await rows();
    expect((row.nextAttemptAt.getTime() - before) / MINUTE).toBeCloseTo(360, 0);
    expect(await job.countStorageDeletions()).toEqual({ pending: 1, failing: 1 });
    expect(log).toHaveBeenCalledWith(
      '[Storage Deletions] 1 objects cannot be deleted from storage',
      expect.objectContaining({ oldest: KEY, attempts: 401 })
    );
    log.mockRestore();
  });

  describe('the cleanup after publishing and the trash', () => {
    const discardedAt = '2026-01-01T00:00:00.000Z';
    const trashed = {
      status: 'trashed',
      discardedAt: new Date(discardedAt),
      purgeAfter: new Date('2026-01-08'),
    };
    const cases: [string, object, string][] = [
      ['storage-cleanup', { status: 'published' }, 'published'],
      ['trash-purge', trashed, 'pending'],
    ];
    const run = (name: string, id: string) =>
      processors[name]({
        data: { deviationId: id, userId: 'artist', discardedAt },
        attemptsMade: 0,
      });

    it.each(cases)('%s keeps the image if the database fails', async (name, fields, state) => {
      await addPost('post', fields, KEY, state);
      await prisma.$executeRawUnsafe(
        `CREATE FUNCTION fail_delete() RETURNS trigger AS 'BEGIN RAISE EXCEPTION ''broken''; END' LANGUAGE plpgsql`
      );
      await prisma.$executeRawUnsafe(
        'CREATE TRIGGER broken BEFORE DELETE ON deviation_files FOR EACH ROW EXECUTE FUNCTION fail_delete()'
      );
      try {
        await expect(run(name, 'post')).rejects.toThrow();
      } finally {
        await prisma.$executeRawUnsafe('DROP FUNCTION fail_delete() CASCADE');
      }

      expect(s3.deleted).toEqual([]);
      expect(await prisma.deviationFile.count()).toBe(1);
      expect(await rows()).toEqual([]);
    });

    it.each(cases)('%s has the image deleted', async (name, fields, state) => {
      await addPost('post', fields, KEY, state);
      await run(name, 'post');
      expect(s3.deleted).toEqual([]);
      expect(await prisma.deviationFile.count()).toBe(0);

      await job.drainStorageDeletions();
      expect(s3.objects.size).toBe(0);
    });

    describe('the picture of a published post', () => {
      const thumbnails = [128, 256, 400, 800].map((width) => ({ width, key: `${KEY}-${width}` }));
      const addPublished = async (fields: object = { thumbnailStatus: 'ready' }, made = true) => {
        await addPost('post', { status: 'published' }, KEY, 'published');
        if (made) {
          for (const { key } of thumbnails) s3.put(key);
          await prisma.deviationFileVariant.createMany({
            data: thumbnails.map(({ width, key }) => ({
              deviationFileId: 'post',
              kind: 'thumbnail',
              version: 1,
              width,
              height: 1,
              format: 'webp',
              storageKey: key,
              fileSize: 1,
            })),
          });
        }
        await prisma.deviationFile.update({ where: { id: 'post' }, data: fields });
      };
      const clean = (attemptsMade = 0) =>
        processors['storage-cleanup']({
          data: { deviationId: 'post', userId: 'artist' },
          opts: { attempts: 5 },
          attemptsMade,
        });
      const picture = async () =>
        (await prisma.deviation.findUnique({ where: { id: 'post' } }))?.thumbnailKey;

      it('stays after the clean-up, and goes with the post', async () => {
        await addPublished();
        await clean();
        await clean(); // A repeated job
        await job.drainStorageDeletions();

        expect(await picture()).toBe(`${KEY}-400`);
        expect([...s3.objects.keys()]).toEqual([`${KEY}-400`]);
        expect(await prisma.deviationFile.count()).toBe(0);
        expect(await rows()).toEqual([]);

        // Nor does a deletion from elsewhere take it
        await shared.queueStorageDeletions(prisma, [`${KEY}-400`]);
        await job.drainStorageDeletions();
        expect(s3.objects.size).toBe(1);

        await prisma.$transaction((tx: any) => shared.deletePosts(tx, { userId: 'artist' }));
        await job.drainStorageDeletions();
        expect(s3.objects.size).toBe(0);
      });

      it('is waited for while it is made, but not for ever', async () => {
        await addPublished({ thumbnailStatus: 'pending' }, false);
        await expect(clean()).rejects.toThrow('still being made');
        expect(await prisma.deviationFile.count()).toBe(1);

        await clean(4);
        expect(await picture()).toBeNull();
        expect(await prisma.deviationFile.count()).toBe(0);
      });
    });

    it('does not purge a post that was restored', async () => {
      await addPost('post', { status: 'draft' });
      expect(await run('trash-purge', 'post')).toMatchObject({ skipped: true });
      expect(await prisma.deviationFile.count()).toBe(1);
      expect(await rows()).toEqual([]);
    });

    it('keeps files that are not live after publishing', async () => {
      await addPost('post', { status: 'published' }, KEY, 'unknown');
      await run('storage-cleanup', 'post');
      expect(await prisma.deviationFile.count()).toBe(1);
    });
  });
});
