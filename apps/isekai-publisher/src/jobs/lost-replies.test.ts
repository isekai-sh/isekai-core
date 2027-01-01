/**
 * No image goes up twice, whatever gets lost on the way.
 *
 * The real worker, publisher core, DeviantArt client and recovery jobs run against a fake
 * DeviantArt and queue. The database is in memory, or a real one if this points to an empty,
 * migrated Postgres:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-publisher exec vitest run lost-replies
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '../test-helpers/memory-db.js';

const world = vi.hoisted(() => {
  const databaseUrl = process.env.INTEGRATION_DATABASE_URL;
  Object.assign(process.env, {
    ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
    PUBLISHER_MAX_ATTEMPTS: '7',
    RATE_LIMITER_ENABLED: 'false',
    METRICS_ENABLED: 'false',
  });
  return {
    databaseUrl,
    posts: [] as Row[],
    users: {} as Record<string, Row>,
    subscriptionJobs: [] as Row[],
    jobs: new Map<string, Row>(),
    crons: {} as Record<string, () => Promise<void>>,
    process: undefined as unknown as (job: Row, token?: string) => Promise<unknown>,
    backoff: undefined as unknown as (tries: number, type: string, error: Error) => number,
    /** Runs before each write, and can fail it or never return, like a killed worker. */
    beforeWrite: undefined as ((model: string, data: Row) => unknown) | undefined,
  };
});

vi.mock('ioredis', () => ({ Redis: class {} }));
vi.mock('node-cron', () => ({
  default: { schedule: (time: string, run: () => Promise<void>) => void (world.crons[time] = run) },
}));
vi.mock('../lib/email-service.js', () => ({ sendRefreshTokenExpiredJobNotification: vi.fn() }));
vi.mock('./storage-cleanup.js', () => ({ queueStorageCleanup: async () => {} }));
vi.mock('../queues/storage-cleanup.js', () => ({ queueStorageCleanup: async () => {} }));
vi.mock('@isekai/shared/storage', () => ({
  getS3Client: () => ({ send: async () => ({ Body: [new Uint8Array([1])] }) }),
  getStorageConfig: () => ({ bucketName: 'test' }),
}));
vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Queue: class {
    async getJob(id: string) {
      const job = world.jobs.get(id);
      return job && { getState: async () => job.state, remove: async () => world.jobs.delete(id) };
    }
    async add(_name: string, data: Row, { jobId, delay = 0 }: Row) {
      const runAt = Date.now() + delay;
      world.jobs.set(jobId, { id: jobId, data, state: 'delayed', runAt, tries: 0 });
    }
  },
  Worker: class {
    constructor(_name: string, process: typeof world.process, options: Row) {
      Object.assign(world, { process, backoff: options.settings.backoffStrategy });
    }
    on() {}
  },
}));

vi.mock('../db/index.js', async (importOriginal) => {
  const write = async (model: string, operation: string, args: any) => {
    if (operation.startsWith('update')) await world.beforeWrite?.(model, args.data);
  };
  if (world.databaseUrl) {
    const actual = await importOriginal<typeof import('../db/index.js')>();
    const prisma = actual.prisma.$extends({
      query: {
        $allModels: {
          async $allOperations({ model, operation, args, query }) {
            await write(model, operation, args);
            return query(args);
          },
        },
      },
    });
    return { ...actual, prisma };
  }

  const { memoryDeviations, memoryFiles } = await import('../test-helpers/memory-db.js');
  const hooked = (model: string, table: Row) =>
    Object.fromEntries(
      Object.entries(table).map(([operation, run]) => [
        operation,
        async (args: Row) => {
          await write(model, operation, args);
          return run(args);
        },
      ])
    );
  const prisma: Row = {
    deviation: hooked('Deviation', memoryDeviations(world)),
    deviationFile: hooked('DeviationFile', memoryFiles(world)),
    user: { findUnique: async ({ where }: Row) => world.users[where.id] ?? null },
    subscriptionQueue: { updateMany: async () => ({ count: 0 }) },
    $transaction: async (work: any) => (Array.isArray(work) ? Promise.all(work) : work(prisma)),
  };
  return { prisma };
});

const MINUTE = 60_000;
const NEVER = new Promise<never>(() => {});

/** What the fake DeviantArt does with a publish call. By default it goes live and says so. */
interface Answer {
  isLive?: boolean;
  /** HTTP status of the reply, or what happens instead of one */
  reply?: number | 'lost' | 'killed' | 'refused connection' | 'not JSON';
  errorCode?: number;
}

const deviantArt = {
  /** Sta.sh items by id, with the file and title they hold */
  stash: new Map<string, { file: string; title: string }>(),
  /** Every image that went live, in order. The same one twice is the fault. */
  live: [] as { id: string; file: string; title: string; at: number }[],
  calls: [] as string[],
  answers: [] as Answer[],
  isGalleryUp: true,
  onSubmit: undefined as (() => unknown) | undefined,
  nextId: 1,
};

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });

  if (url.includes('/gallery/all')) {
    if (!deviantArt.isGalleryUp) return json(503, {});
    const results = deviantArt.live.map((item) => ({
      deviationid: item.id,
      url: `https://www.deviantart.com/artist/art/${item.id}`,
      title: item.title,
      published_time: String(Math.floor(item.at / 1000)),
    }));
    return json(200, { results: results.reverse(), has_more: false, next_offset: null });
  }

  if (url.endsWith('/stash/submit')) {
    await deviantArt.onSubmit?.();
    const form = init!.body as FormData;
    const existing = form.get('itemid') as string | null;
    if (existing && !deviantArt.stash.has(existing)) return json(400, { error_code: 1 });
    const id = existing ?? String(deviantArt.nextId++);
    deviantArt.stash.set(id, {
      file: (form.get('file') as File).name,
      title: form.get('title') as string,
    });
    return json(200, { itemid: Number(id) });
  }

  const itemId = new URLSearchParams(init!.body as string).get('itemid')!;
  const item = deviantArt.stash.get(itemId)!;
  deviantArt.calls.push(item?.file ?? 'gone');
  const answer = deviantArt.answers.shift() ?? {};
  const reply = answer.reply ?? 200;
  const isLive = answer.isLive ?? reply === 200;
  const id = `da-${deviantArt.nextId++}`;
  if (isLive) deviantArt.live.push({ id, ...item, at: Date.now() });

  if (reply === 'killed') return NEVER;
  if (reply === 'lost') throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  if (reply === 'refused connection') {
    throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
  }
  if (reply === 'not JSON') return new Response('<html>', { status: 200 });
  if (reply !== 200) return json(reply, { error: 'x', error_code: answer.errorCode });
  return json(200, { deviationid: id, url: `https://www.deviantart.com/artist/art/${id}` });
}

let queues: typeof import('../queues/deviation-publisher.js');
let prisma: any;

/** Run a job and do with it what BullMQ would. A killed worker leaves it active. */
function startJob(job: Row): Promise<void> {
  job.state = 'active';
  const bullJob = {
    id: job.id,
    data: job.data,
    opts: { attempts: 7 },
    attemptsMade: job.tries,
    attemptsStarted: job.tries + 1,
    moveToDelayed: async (runAt: number) => void Object.assign(job, { state: 'delayed', runAt }),
  };
  return world.process(bullJob).then(
    () => void (job.state = 'completed'),
    (error) => {
      if (error.name === 'DelayedError') return;
      job.tries += 1;
      if (error.name === 'UnrecoverableError' || job.tries >= 7) job.state = 'failed';
      else {
        const runAt = Date.now() + world.backoff(job.tries, 'custom', error);
        Object.assign(job, { state: 'delayed', runAt });
      }
    }
  );
}

/** Let time pass with the publisher and its recovery jobs running. */
async function live(minutes: number) {
  const realDelay = (ms: number) => new Promise<'busy'>((done) => setTimeout(done, ms, 'busy'));
  for (let minute = 0; minute < minutes; minute++) {
    for (const job of [...world.jobs.values()]) {
      if (job.state !== 'delayed' || job.runAt > Date.now()) continue;
      // One that does not end was killed: Redis forgets it and recovery has to find the post
      const ended = await Promise.race([startJob(job), realDelay(900)]);
      if (ended === 'busy') world.jobs.delete(job.id);
    }
    vi.setSystemTime(Date.now() + MINUTE);
    if (minute % 10 === 9) await world.crons['*/10 * * * *']();
    if (minute % 15 === 14) await world.crons['*/15 * * * *']();
    if (minute % 2 === 1) await world.crons['*/2 * * * *']?.();
  }
}

let postCount = 0;

async function addPost(fields: Row = {}, files: Row[] = [{}]): Promise<string> {
  const id = `post-${++postCount}`;
  const now = new Date();
  const post = {
    id,
    userId: 'artist',
    title: `Picture ${id}`,
    description: null,
    status: 'scheduled',
    deviationId: null,
    scheduledAt: now,
    actualPublishAt: now,
    updatedAt: now,
    uploadMode: files.length > 1 ? 'multiple' : 'single',
    stashOnly: false,
    stashItemId: null,
    automationId: null,
    executionLockId: null,
    executionLockedAt: null,
    retryCount: 0,
    allowFreeDownload: false,
    tags: [],
    galleryIds: [],
    ...fields,
  };
  const rows = files.map((file, index) => ({
    id: `${id}-${index + 1}`,
    originalFilename: `${id}-${index + 1}.png`,
    storageKey: `${id}-${index + 1}`,
    storageUrl: 'x',
    mimeType: 'image/png',
    fileSize: 1,
    sortOrder: index,
    createdAt: now,
    publishState: 'pending',
    publishStartedAt: null,
    stashItemId: null,
    stashOutdated: false,
    daDeviationId: null,
    daUrl: null,
    ...file,
  }));
  if (world.databaseUrl) {
    await prisma.deviation.create({ data: { ...post, files: { create: rows } } });
  } else {
    world.posts.push({ ...post, files: rows, subscriptionQueues: [] });
  }
  return id;
}

async function getPost(id: string): Promise<Row> {
  const post = await prisma.deviation.findFirst({ where: { id }, include: { files: true } });
  post.files.sort((a: Row, b: Row) => a.sortOrder - b.sortOrder);
  return post;
}

/** Put a post on its way out, like Publish now and Retry do. */
async function send(id: string) {
  const now = new Date();
  await prisma.deviation.update({
    where: { id },
    data: { status: 'publishing', scheduledAt: now, actualPublishAt: now, retryCount: 0 },
  });
  const { uploadMode } = await getPost(id);
  await queues.publishDeviationNow(id, 'artist', uploadMode);
}

const fileStates = async (id: string) =>
  (await getPost(id)).files.map((file: Row) => file.publishState);
const liveFiles = () => deviantArt.live.map((item) => item.file);
const MAY_BE_LIVE = { status: 'failed', errorMessage: expect.stringContaining('already be live') };

describe('publishing when something gets lost', () => {
  beforeAll(async () => {
    const realSetTimeout = globalThis.setTimeout;
    // The pauses between files and between tries to save
    vi.stubGlobal('setTimeout', (run: () => void, ms = 0, ...args: []) =>
      realSetTimeout(run, ms === 1000 || (ms >= 3000 && ms < 4000) ? 0 : ms, ...args)
    );
    vi.stubGlobal('fetch', fakeFetch);
    vi.stubGlobal('setInterval', () => 0);
    queues = await import('../queues/deviation-publisher.js');
    ({ prisma } = (await import('../db/index.js')) as any);
    const user = {
      id: 'artist',
      deviantartId: 'artist',
      username: 'artist',
      accessToken: 'token',
      refreshToken: 'token',
      tokenExpiresAt: new Date('2100-01-01'),
      refreshTokenExpiresAt: new Date('2100-01-01'),
      deviantArtAuthState: 'active',
    };
    if (world.databaseUrl)
      await prisma.user.upsert({ where: { id: user.id }, create: user, update: user });
    world.users.artist = user;
    (await import('./past-due-recovery.js')).startPastDueRecovery();
    (await import('./stuck-job-recovery.js')).startStuckJobRecovery();
  });

  afterAll(async () => {
    if (world.databaseUrl) await prisma.user.delete({ where: { id: 'artist' } });
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1000 });
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    world.jobs.clear();
    world.posts.length = 0;
    world.beforeWrite = undefined;
    deviantArt.stash.clear();
    Object.assign(deviantArt, {
      live: [],
      calls: [],
      answers: [],
      isGalleryUp: true,
      onSubmit: undefined,
    });
  });

  afterEach(async () => {
    world.beforeWrite = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (world.databaseUrl) await prisma.deviation.deleteMany({});
    // True for every case here
    expect(new Set(liveFiles()).size).toBe(liveFiles().length);
  });

  describe('with three files', () => {
    it('sends only the second and third again after the second was refused', async () => {
      const id = await addPost({}, [{}, {}, {}]);
      deviantArt.answers = [{}, { reply: 400 }];

      await send(id);
      await live(5);
      expect(await fileStates(id)).toEqual(['published', 'failed', 'pending']);
      expect(deviantArt.calls).toEqual([`${id}-1.png`, `${id}-2.png`]);

      await send(id);
      await live(5);

      const post = await getPost(id);
      expect(liveFiles()).toEqual([`${id}-1.png`, `${id}-2.png`, `${id}-3.png`]);
      expect(post.files.map((file: Row) => file.daDeviationId)).toEqual(
        deviantArt.live.map((item) => item.id)
      );
      expect(new Set(post.files.map((file: Row) => file.stashItemId)).size).toBe(3);
      expect(post).toMatchObject({
        status: 'published',
        deviationId: deviantArt.live[0].id,
        deviationUrl: post.files[0].daUrl,
      });
    });

    it('goes on with the second file after a rate limit', async () => {
      const id = await addPost({}, [{}, {}, {}]);
      deviantArt.answers = [{}, { reply: 429 }, { reply: 429 }];

      await send(id);
      await live(10);

      expect((await getPost(id)).status).toBe('published');
      expect(deviantArt.calls.filter((file) => file === `${id}-1.png`)).toHaveLength(1);
      expect(liveFiles()).toHaveLength(3);
    });

    it('goes on with the third when a server error hid that the second is live', async () => {
      const id = await addPost({}, [{}, {}, {}]);
      deviantArt.answers = [{}, { reply: 503, isLive: true }];

      await send(id);
      await live(10);

      const post = await getPost(id);
      expect(post.status).toBe('published');
      expect(post.files[1].daDeviationId).toBe(deviantArt.live[1].id);
      expect(deviantArt.calls).toHaveLength(3);
    });

    it('stops before the third when nobody knows about the second', async () => {
      const id = await addPost({}, [{}, {}, {}]);
      deviantArt.answers = [{}, { reply: 500 }];

      await send(id);
      await live(60);

      expect(await fileStates(id)).toEqual(['published', 'unknown', 'pending']);
      expect(await getPost(id)).toMatchObject(MAY_BE_LIVE);
      expect(deviantArt.calls).toHaveLength(2);
    });
  });

  it.each<[string, Answer]>([
    ['the reply is lost', { reply: 'lost', isLive: true }],
    ['the reply cannot be read', { reply: 'not JSON', isLive: true }],
    ['the worker is killed during the call', { reply: 'killed', isLive: true }],
  ])('finds the post in the gallery when %s', async (_name, answer) => {
    const id = await addPost();
    deviantArt.answers = [answer];
    // It takes a few minutes to show up
    deviantArt.isGalleryUp = false;

    await send(id);
    await live(5);
    expect((await getPost(id)).status).not.toBe('published');
    deviantArt.isGalleryUp = true;
    await live(60);

    const [found] = deviantArt.live;
    expect(await getPost(id)).toMatchObject({
      status: 'published',
      deviationId: found.id,
      files: [{ publishState: 'published', daDeviationId: found.id }],
    });
    expect(deviantArt.calls).toHaveLength(1);
  });

  it.each<[string, Answer, boolean]>([
    ['a lost reply', { reply: 'lost' }, true],
    ['a server error', { reply: 502 }, true],
    ['a worker killed during the call', { reply: 'killed' }, true],
    ['a live post while the gallery is down', { reply: 'lost', isLive: true }, false],
    ['the answer "already published"', { reply: 400, errorCode: 9 }, true],
    ['the answer "not found"', { reply: 400, errorCode: 7 }, true],
  ])('asks the artist instead of sending again after %s', async (_name, answer, isGalleryUp) => {
    const id = await addPost();
    deviantArt.answers = [answer];
    deviantArt.isGalleryUp = isGalleryUp;

    await send(id);
    await live(120);

    expect(await getPost(id)).toMatchObject({
      ...MAY_BE_LIVE,
      scheduledAt: null,
      executionLockId: null,
      files: [{ publishState: 'unknown' }],
    });
    expect(deviantArt.calls).toHaveLength(1);

    // Even if something queues it again
    await send(id);
    await live(60);
    expect(await getPost(id)).toMatchObject(MAY_BE_LIVE);
    expect(deviantArt.calls).toHaveLength(1);
  });

  it('publishes once when the worker is killed before the call', async () => {
    const id = await addPost();
    deviantArt.onSubmit = () => NEVER;
    await send(id);
    await live(1);
    deviantArt.onSubmit = undefined;

    await live(60);

    expect((await getPost(id)).status).toBe('published');
    expect(deviantArt.calls).toHaveLength(1);
  });

  it('finds the post when the worker is killed between the reply and saving it', async () => {
    const id = await addPost();
    let isKilled = false;
    world.beforeWrite = (_model, data) => {
      if (isKilled || deviantArt.live.length === 0) return;
      isKilled = true;
      return data && NEVER;
    };

    await send(id);
    await live(60);

    expect(isKilled).toBe(true);
    expect(await getPost(id)).toMatchObject({
      status: 'published',
      deviationId: deviantArt.live[0].id,
    });
    expect(deviantArt.calls).toHaveLength(1);
  });

  it('finds the post when the database is down right after the reply', async () => {
    const id = await addPost();
    world.beforeWrite = () => {
      if (deviantArt.live.length > 0) throw new Error('Database is down');
    };
    await send(id);
    await live(3);
    world.beforeWrite = undefined;

    await live(60);

    expect((await getPost(id)).status).toBe('published');
    expect(deviantArt.calls).toHaveLength(1);
  });

  describe('when the post cannot be saved after all files went live', () => {
    const failToSave = (_model: string, data: Row) => {
      if (data.status === 'published') throw new Error('Transaction expired');
    };

    it('saves it later without sending anything', async () => {
      const id = await addPost({}, [{}, {}]);
      world.beforeWrite = failToSave;
      await send(id);
      await live(1);
      world.beforeWrite = undefined;

      await live(30);

      expect((await getPost(id)).status).toBe('published');
      expect(deviantArt.calls).toHaveLength(2);
    });

    it('ends as failed, not as a draft, and a retry only saves it', async () => {
      const id = await addPost({}, [{}, {}]);
      world.beforeWrite = failToSave;
      await send(id);
      await live(60);
      expect(await getPost(id)).toMatchObject({
        status: 'failed',
        errorMessage: expect.stringContaining('is live on DeviantArt'),
      });
      world.beforeWrite = undefined;

      await send(id);
      await live(2);

      expect((await getPost(id)).status).toBe('published');
      expect(deviantArt.calls).toHaveLength(2);
    });
  });

  it('asks at once about a repaired post, which has no start time to search around', async () => {
    deviantArt.stash.set('900', { file: 'old.png', title: 'Old' });
    const id = await addPost({ stashItemId: '900' }, [
      { publishState: 'unknown', stashItemId: '900' },
    ]);

    await send(id);
    await live(1);

    expect(await getPost(id)).toMatchObject(MAY_BE_LIVE);
    await live(60);
    expect(deviantArt.calls).toHaveLength(0);
  });

  it.each(['started', 'published'])(
    'recovers a post with a %s file that has no tries left',
    async (publishState) => {
      const startedAt = new Date();
      const id = await addPost({ title: 'Last try', retryCount: 7, status: 'publishing' }, [
        {
          publishState,
          publishStartedAt: startedAt,
          daDeviationId: publishState === 'published' ? 'da-x' : null,
          daUrl: publishState === 'published' ? 'https://www.deviantart.com/a/art/x-1' : null,
        },
      ]);
      deviantArt.live.push({ id: 'da-x', file: 'x', title: 'Last try', at: Date.now() });

      await live(60);

      expect(await getPost(id)).toMatchObject({ status: 'published', deviationId: 'da-x' });
      expect(deviantArt.calls).toHaveLength(0);
    }
  );

  it.each<[string, (title: string) => Promise<void>]>([
    [
      'two posts in the gallery fit',
      async (title) => {
        for (const id of ['da-a', 'da-b']) {
          deviantArt.live.push({ id, file: id, title, at: Date.now() });
        }
      },
    ],
    [
      'the one that fits is known to be another post',
      async (title) => {
        deviantArt.live.push({ id: 'da-known', file: 'known', title, at: Date.now() });
        await addPost({ status: 'published', deviationId: 'da-known', title });
      },
    ],
    [
      'another post with this title is just as uncertain',
      async (title) => {
        deviantArt.live.push({ id: 'da-a', file: 'a', title, at: Date.now() });
        await addPost({ status: 'failed', title }, [{ publishState: 'unknown' }]);
      },
    ],
    [
      'the one that fits is older',
      async (title) => {
        const at = Date.now() - 60 * MINUTE;
        deviantArt.live.push({ id: 'da-a', file: 'a', title, at });
      },
    ],
  ])('does not guess when %s', async (_name, prepare) => {
    const id = await addPost({ title: 'Same title' });
    await prepare('Same title');
    deviantArt.answers = [{ reply: 'lost' }];

    await send(id);
    await live(60);

    expect(await getPost(id)).toMatchObject({ ...MAY_BE_LIVE, deviationId: null });
    expect(deviantArt.calls).toHaveLength(1);
  });

  it('tries again when the call never left', async () => {
    const id = await addPost();
    deviantArt.answers = [{ reply: 'refused connection' }, { reply: 'refused connection' }];

    await send(id);
    await live(20);

    expect((await getPost(id)).status).toBe('published');
    expect(liveFiles()).toHaveLength(1);
  });

  it('does not send a file when another worker took the post over', async () => {
    const id = await addPost();
    let release = () => {};
    deviantArt.onSubmit = () => new Promise<void>((resolve) => void (release = resolve));
    await send(id);
    await live(1); // This worker hangs in the upload until its lock is stale
    deviantArt.onSubmit = undefined;
    await live(60);
    expect((await getPost(id)).status).toBe('published');

    release();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(deviantArt.calls).toHaveLength(1);
    expect((await getPost(id)).status).toBe('published');
  });

  describe('after an edit', () => {
    it.each(['publishing', 'scheduled'])('sends the new title of a %s post', async (status) => {
      const id = await addPost({ status: 'draft', scheduledAt: null, stashItemId: '900' }, [
        { stashItemId: '900', stashOutdated: true },
      ]);
      deviantArt.stash.set('900', { file: `${id}-1.png`, title: 'Old title' });
      await prisma.deviation.update({ where: { id }, data: { title: 'New title', status } });

      await send(id);
      await live(2);

      expect(deviantArt.live).toMatchObject([{ title: 'New title' }]);
      // The same item was overwritten
      expect((await getPost(id)).files[0]).toMatchObject({
        stashItemId: '900',
        stashOutdated: false,
      });
    });

    it('asks the artist when the Sta.sh item to overwrite is gone', async () => {
      const id = await addPost({ stashItemId: '900' }, [
        { stashItemId: '900', stashOutdated: true },
      ]);

      await send(id);
      await live(10);

      expect(await getPost(id)).toMatchObject(MAY_BE_LIVE);
      expect(deviantArt.calls).toHaveLength(0);
    });
  });
});
