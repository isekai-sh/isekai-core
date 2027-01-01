/**
 * The real queue, worker, rate limiter and DeviantArt client against a real Redis and a
 * local stand-in for DeviantArt. Only the database and file storage are in memory.
 *
 * Needs an empty Redis database, which it clears afterwards:
 *   INTEGRATION_REDIS_URL=redis://localhost:6379/15 pnpm --filter isekai-publisher test
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '../test-helpers/memory-db.js';

const redisUrl = process.env.INTEGRATION_REDIS_URL;

const world = vi.hoisted(() => {
  // Read by the queue module when it loads
  Object.assign(process.env, {
    REDIS_URL: process.env.INTEGRATION_REDIS_URL,
    PUBLISHER_MAX_ATTEMPTS: '7',
    PUBLISHER_CONCURRENCY: '2',
    PUBLISHER_MAX_STALLED_COUNT: '2',
    PUBLISHER_STALE_CHECK_INTERVAL_MS: '200',
    PUBLISHER_LIMITER_MAX: '50',
    PUBLISHER_JOB_TIMEOUT_MS: '3000',
    RATE_LIMITER_ENABLED: 'true',
    RATE_LIMITER_BASE_DELAY_MS: '100',
    RATE_LIMITER_MAX_DELAY_MS: '500',
    METRICS_ENABLED: 'false',
  });
  return { posts: [] as Row[], users: {} as Record<string, Row> };
});

vi.mock('../db/index.js', async () => {
  const { memoryDeviations, memoryFiles } = await import('../test-helpers/memory-db.js');
  const prisma: Row = {
    deviation: memoryDeviations(world),
    deviationFile: memoryFiles(world),
    user: { findUnique: async ({ where }: Row) => world.users[where.id] ?? null },
    subscriptionQueue: { updateMany: async () => ({ count: 0 }) },
    $transaction: async (work: any) => (Array.isArray(work) ? Promise.all(work) : work(prisma)),
  };
  return { prisma };
});
vi.mock('@isekai/shared/storage', () => ({
  getS3Client: () => ({ send: async () => ({ Body: [new Uint8Array([1, 2, 3])] }) }),
  getStorageConfig: () => ({ bucketName: 'test' }),
}));
vi.mock('./storage-cleanup.js', () => ({ queueStorageCleanup: async () => {} }));
vi.mock('../lib/email-service.js', () => ({ sendRefreshTokenExpiredJobNotification: vi.fn() }));

/** A publish answer without a status never comes, although the post goes live. */
type Answer = { status?: number; retryAfter?: string };

describe.skipIf(!redisUrl)('publishing through Redis', () => {
  const realFetch = globalThis.fetch;
  let redis: Redis;
  let server: Server;
  let queues: typeof import('./deviation-publisher.js');
  /** What DeviantArt answers each account's next publish requests with; then it succeeds. */
  const answers: Record<string, Answer[]> = {};
  /** When each account's publish requests arrived. */
  const requests: Record<string, number[]> = {};
  /** What Sta.sh answers each account's next uploads with, and when they arrived. */
  const uploadAnswers: Record<string, Answer[]> = {};
  const uploads: Record<string, number[]> = {};
  /** When each account's post went live. */
  const live: Record<string, number[]> = {};

  beforeAll(async () => {
    redis = new Redis(redisUrl!);
    if ((await redis.dbsize()) > 0) {
      await redis.quit();
      throw new Error('INTEGRATION_REDIS_URL must point to an empty Redis database');
    }

    server = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        const reply = (status: number, body: Row, headers: Record<string, string> = {}) => {
          response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
          response.end(JSON.stringify(body));
        };
        const account = request.headers.authorization!.replace('Bearer token-', '');
        if (request.url!.endsWith('/stash/submit')) {
          (uploads[account] ??= []).push(Date.now());
          const answer = uploadAnswers[account]?.shift();
          return answer ? reply(answer.status!, { error: 'scripted' }) : reply(200, { itemid: 1 });
        }
        if (request.url!.includes('/gallery/all')) {
          const results = (live[account] ?? []).map((at) => ({
            deviationid: `da-${account}`,
            url: 'https://example.com',
            title: account,
            published_time: String(Math.floor(at / 1000)),
          }));
          return reply(200, { results, has_more: false });
        }

        (requests[account] ??= []).push(Date.now());
        const answer = answers[account]?.shift();
        if (!answer || !answer.status) (live[account] ??= []).push(Date.now());
        if (!answer)
          return reply(200, { deviationid: `da-${account}`, url: 'https://example.com' });
        if (!answer.status) return; // Live, but the reply never comes
        const headers = answer.retryAfter ? { 'Retry-After': answer.retryAfter } : {};
        reply(answer.status, { error: 'scripted' }, headers);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      realFetch(url.replace('https://www.deviantart.com', base), init)
    );

    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    // The shortest jitter, and posts of one account are not spread
    vi.spyOn(Math, 'random').mockReturnValue(0);
    queues = await import('./deviation-publisher.js');
    await queues.deviationPublisherWorker.waitUntilReady();
  });

  afterAll(async () => {
    await queues?.deviationPublisherWorker.close();
    await queues?.deviationPublisherQueue.close();
    if (queues) await redis.flushdb();
    if (redis.status !== 'end') await redis.quit();
    server?.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    world.posts.length = 0;
  });

  /** A due post on its own account, queued. Each test uses new names. */
  async function publishPost(account: string, script: Answer[]) {
    answers[account] = script;
    requests[account] = [];
    world.users[account] = {
      id: account,
      username: account,
      accessToken: `token-${account}`,
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
      deviantArtAuthState: 'active',
    };
    const now = new Date();
    world.posts.push({
      id: account,
      userId: account,
      title: account,
      status: 'scheduled',
      scheduledAt: now,
      actualPublishAt: now,
      stashOnly: false,
      stashItemId: null,
      executionLockId: null,
      executionLockedAt: null,
      executionVersion: 0,
      retryCount: 0,
      allowFreeDownload: false,
      tags: [],
      galleryIds: [],
      files: [
        {
          id: `${account}-file`,
          storageKey: 'file',
          mimeType: 'image/png',
          originalFilename: 'a.png',
          sortOrder: 0,
          publishState: 'pending',
          publishStartedAt: null,
          stashItemId: null,
          stashOutdated: false,
        },
      ],
    });
    await queues.publishDeviationNow(account, account, 'single');
  }

  const findPost = (id: string) => world.posts.find((post) => post.id === id)!;
  const findJob = async (id: string) =>
    (await queues.deviationPublisherQueue.getJob(`deviation-${id}`))!;
  const until = (check: () => unknown, timeout = 5_000) =>
    vi.waitFor(
      async () => {
        await check();
      },
      { timeout, interval: 25 }
    );

  it('publishes once, at the right time, after a burst of 429s', async () => {
    // More of them than attempts (7) and allowed stalls (2), with the stalled check
    // running every 200 ms
    const burst = Array.from({ length: 9 }, () => ({ status: 429, retryAfter: '1' }));
    await publishPost('burst', burst);

    await until(() => expect(findPost('burst').status).toBe('published'), 30_000);

    const times = requests.burst;
    expect(times).toHaveLength(10);
    for (let i = 1; i < times.length; i++) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(1_000);
      expect(times[i] - times[i - 1]).toBeLessThan(3_000);
    }
    await until(async () => expect(await (await findJob('burst')).getState()).toBe('completed'));
    const job = await findJob('burst');
    expect(job.stalledCounter).toBe(0);
    expect(job.attemptsMade).toBe(1); // BullMQ counts the one that completed
    expect(findPost('burst')).toMatchObject({ retryCount: 1, executionLockId: null });
  }, 40_000);

  it('does not hold up other accounts while one is limited', async () => {
    await publishPost('limited', [{ status: 429, retryAfter: '600' }]);
    await until(async () => expect(await (await findJob('limited')).getState()).toBe('delayed'));

    const queuedAt = Date.now();
    await publishPost('other', []);
    await until(() => expect(findPost('other').status).toBe('published'));

    expect(requests.other[0] - queuedAt).toBeLessThan(2_000);
    const job = await findJob('limited');
    expect(await job.getState()).toBe('delayed');
    expect(job.delay).toBeGreaterThan(595_000);
    expect(job.attemptsMade).toBe(0);
    expect(requests.limited).toHaveLength(1);
    expect(findPost('limited')).toMatchObject({ status: 'scheduled', executionLockId: null });
  }, 15_000);

  it('waits longer after each 503 to an upload and publishes when they stop', async () => {
    uploadAnswers.outage = Array.from({ length: 5 }, () => ({ status: 503 }));
    await publishPost('outage', []);

    const delays: number[] = [];
    for (let failure = 1; failure <= 5; failure++) {
      await until(async () => {
        const job = await findJob('outage');
        expect(await job.getState()).toBe('delayed');
        expect(job.attemptsMade).toBe(failure);
      });
      // The delay is in force: nothing happens until the test skips it
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(uploads.outage).toHaveLength(failure);
      expect(findPost('outage').status).toBe('scheduled');

      const job = await findJob('outage');
      delays.push(job.delay);
      await job.promote();
    }

    await until(() => expect(findPost('outage').status).toBe('published'));
    expect(uploads.outage).toHaveLength(6);
    expect(requests.outage).toHaveLength(1);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(delays.reduce((total, delay) => total + delay, 0)).toBeGreaterThanOrEqual(30 * 60_000);
  }, 30_000);

  it('looks in the gallery instead of publishing again after a 503 to the publish call', async () => {
    await publishPost('hidden', [{ status: 503 }]);
    await until(async () => expect(await (await findJob('hidden')).getState()).toBe('delayed'));
    expect(findPost('hidden').files[0].publishState).toBe('unknown');
    live.hidden = [Date.now()]; // It did go live

    await (await findJob('hidden')).promote();

    await until(() => expect(findPost('hidden').status).toBe('published'));
    expect(findPost('hidden').deviationId).toBe('da-hidden');
    expect(requests.hidden).toHaveLength(1);
  }, 15_000);

  // Replaces the worker, so it has to stay the last one
  it('does not publish again after the worker is killed during the publish call', async () => {
    await publishPost('killed', [{}]);
    await until(() => expect(requests.killed).toHaveLength(1));
    expect(findPost('killed').files[0].publishState).toBe('started');

    // Gone without finishing its job or giving up its locks, as after a kill
    await queues.deviationPublisherWorker.close(true);
    await queues.deviationPublisherQueue.close();
    vi.resetModules();
    queues = await import('./deviation-publisher.js');
    await queues.deviationPublisherWorker.waitUntilReady();

    // BullMQ hands the job out again, but the post is still locked
    await until(
      async () => expect(await (await findJob('killed')).getState()).toBe('completed'),
      20_000
    );
    expect(findPost('killed').status).toBe('scheduled');
    expect(requests.killed).toHaveLength(1);

    // Later, recovery finds the post with its stale lock
    const post = findPost('killed');
    const hourAgo = new Date(Date.now() - 3_600_000);
    Object.assign(post, { executionLockedAt: hourAgo, actualPublishAt: hourAgo });
    const { runPastDueRecovery } = await import('../jobs/past-due-recovery.js');
    await runPastDueRecovery();
    await (await findJob('killed')).promote();

    await until(() => expect(findPost('killed').status).toBe('published'));
    expect(findPost('killed').deviationId).toBe('da-killed');
    expect(requests.killed).toHaveLength(1);
  }, 40_000);
});
