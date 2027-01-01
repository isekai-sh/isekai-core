/**
 * Scheduler, recovery and publisher core together, on an in-memory database and queue:
 * whatever happens to a post on its way out, it is published once or ends with a reason.
 */
import { publishDeviationJob, PublishDeferredError } from '@isekai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCategorizer } from '../lib/error-categorizer.js';
import { publishBackoff } from '../lib/publish-retry.js';
import { AdaptiveRateLimiter } from '../lib/rate-limiter.js';
import type { Row } from '../test-helpers/memory-db.js';

const world = vi.hoisted(() => ({
  posts: [] as Row[],
  users: {} as Record<string, Row>,
  automations: [] as Row[],
  subscriptionJobs: [] as Row[],
  commitFails: false,
  jobs: new Map<string, Row>(),
  queue: 'up' as 'up' | 'down' | 'hangs',
}));

vi.mock('../db/index.js', async () => {
  const { memoryDeviations } = await import('../test-helpers/memory-db.js');
  const prisma: Row = {
    deviation: memoryDeviations(world),
    user: { findUnique: async ({ where }: Row) => world.users[where.id] ?? null },
    automation: {
      findMany: async () => world.automations,
      updateMany: async () => ({ count: 1 }),
    },
    automationScheduleRule: {
      findMany: async () => [],
      updateMany: async () => ({ count: 1 }),
    },
    automationScheduleOccurrence: { createMany: async () => ({ count: 1 }) },
    automationExecutionLog: { create: async () => ({ id: 'log' }), update: async () => ({}) },
    subscriptionQueue: {
      create: async ({ data }: Row) => void world.subscriptionJobs.push(data),
      createMany: async ({ data }: Row) => {
        world.subscriptionJobs.push(...data);
        return { count: data.length };
      },
      updateMany: async ({ where, data }: Row) => {
        const found = world.subscriptionJobs.filter((job) => job.deviationId === where.deviationId);
        found.forEach((job) => Object.assign(job, data));
        return { count: found.length };
      },
    },
    $transaction: async (callback: (tx: Row) => Promise<unknown>) => {
      const before = world.posts.map((post) => ({ ...post }));
      try {
        const result = await callback(prisma);
        if (world.commitFails) throw new Error('Transaction expired');
        return result;
      } catch (error) {
        world.posts = before;
        throw error;
      }
    },
  };
  return { prisma };
});

vi.mock('../queues/deviation-publisher.js', () => ({
  deviationPublisherQueue: {
    getJob: async (id: string) => {
      const job = world.jobs.get(id);
      return (
        job && {
          attemptsMade: job.attemptsMade,
          getState: async () => job.state,
          remove: async () => void world.jobs.delete(id),
        }
      );
    },
  },
  scheduleDeviation: async (deviationId: string, userId: string, at: Date, uploadMode: string) => {
    if (world.queue === 'down') throw new Error('Queue is down');
    if (world.queue === 'hangs') return new Promise(() => {});
    world.jobs.set(`deviation-${deviationId}`, {
      state: 'delayed',
      runAt: at.getTime(),
      attemptsMade: 0,
      stalls: 0,
      data: { deviationId, userId, uploadMode },
    });
  },
}));

const MINUTE = 60_000;
const publish = vi.fn();

const wait = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);

/** Run a job and then do with it what BullMQ would. */
async function runJob(id: string) {
  const { prisma } = await import('../db/index.js');
  const job = world.jobs.get(id)!;
  const log = { info() {}, warn() {}, error() {} };
  const limiter = new AdaptiveRateLimiter(null);
  job.state = 'active';
  job.startedAt = Date.now();
  try {
    const result = await publishDeviationJob(
      { id, data: job.data, attemptsMade: job.attemptsMade, opts: { attempts: 7 } } as any,
      {
        prisma,
        logger: { createJobLogger: () => log },
        rateLimiter: {
          shouldAllowRequest: async () => ({ allowed: true }),
          recordSuccess: async () => {},
          recordFailure: limiter.recordFailure.bind(limiter),
        },
        metricsCollector: {
          recordJobStart() {},
          recordJobSuccess() {},
          recordJobFailure() {},
          recordRateLimitHit() {},
          recordJobRetry() {},
        },
        publishToDeviantArt: publish,
        queueStorageCleanup: async () => {},
        errorCategorizer: new ErrorCategorizer(),
      }
    );
    job.state = 'completed';
    return result;
  } catch (error: any) {
    if (error instanceof PublishDeferredError) {
      Object.assign(job, { state: 'delayed', runAt: Date.now() + error.waitMs });
      return;
    }
    job.attemptsMade += 1;
    if (error.name === 'UnrecoverableError' || job.attemptsMade >= 7) {
      job.state = 'failed';
      return;
    }
    const delay = publishBackoff(job.attemptsMade, 'custom', error);
    Object.assign(job, { state: 'delayed', runAt: Date.now() + delay });
  }
}

async function runDueJobs() {
  for (const [id, job] of world.jobs) {
    if (job.state === 'delayed' && job.runAt <= Date.now()) await runJob(id);
  }
}

/** One recovery run, then the jobs it queued a minute ahead. */
async function recover() {
  const { runPastDueRecovery } = await import('./past-due-recovery.js');
  await runPastDueRecovery();
  wait(1);
  await runDueJobs();
}

async function runScheduler() {
  const { runAutoSchedulerManually } = await import('./auto-scheduler.js');
  await runAutoSchedulerManually();
}

function addPost(id: string, fields: Row = {}) {
  const post = {
    id,
    userId: 'artist',
    status: 'draft',
    scheduledAt: null,
    actualPublishAt: null,
    stashItemId: null,
    stashOnly: false,
    executionLockId: null,
    executionLockedAt: null,
    executionVersion: 0,
    retryCount: 0,
    curationStatus: 'curated',
    createdAt: new Date(),
    uploadMode: 'single',
    files: [{ id: `file-${id}` }],
    subscriptionQueues: [],
    ...fields,
  };
  world.posts.push(post);
  return id;
}
const findPost = (id: string) => world.posts.find((post) => post.id === id)!;

const publishingAutomation = () => ({
  id: 'automation',
  userId: 'artist',
  kind: 'publishing',
  draftSelectionMethod: 'fifo',
  jitterMinSeconds: 0,
  jitterMaxSeconds: 0,
  scheduleRules: [
    { id: 'rule', type: 'fixed_interval', intervalMinutes: 60, nextRunAt: new Date() },
  ],
  defaultValues: [],
});

describe('posts that were scheduled but not queued', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2030-01-01T10:00:00Z') });
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    publish.mockReset().mockResolvedValue({ deviationId: 'da-1', url: 'https://example.com/1' });
    world.jobs.clear();
    Object.assign(world, { posts: [], subscriptionJobs: [], commitFails: false, queue: 'up' });
    world.users = { artist: { id: 'artist', deviantArtAuthState: 'active' } };
    world.automations = [publishingAutomation()];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('queues nothing when the scheduling transaction rolls back', async () => {
    addPost('post');
    world.commitFails = true;

    await runScheduler();

    expect(findPost('post').status).toBe('draft');
    expect(world.jobs.size).toBe(0);
  });

  it.each(['down', 'hangs'] as const)(
    'publishes once when the queue %s right after the commit',
    async (queue) => {
      addPost('post', { retryCount: 6 }); // Left from an earlier schedule
      world.queue = queue;
      const run = runScheduler();
      // A queue that never answers leaves the same state behind as a crash at this point
      if (queue === 'down') await run;
      else await vi.advanceTimersByTimeAsync(0);
      expect(findPost('post')).toMatchObject({ status: 'scheduled', retryCount: 0 });
      expect(world.jobs.size).toBe(0);

      world.queue = 'up';
      wait(10);
      await recover();

      expect(findPost('post')).toMatchObject({ status: 'published', deviationId: 'da-1' });
      expect(publish).toHaveBeenCalledOnce();

      // Neither another recovery run nor a late copy of the job publishes it again
      wait(10);
      await recover();
      await runJob('deviation-post');
      expect(publish).toHaveBeenCalledOnce();
    }
  );

  it('still stages a draft for subscribers when the queue is down', async () => {
    addPost('post');
    world.automations[0].kind = 'subscription';
    world.automations[0].subscriptionDryRun = true;
    world.automations[0].subscriptionTierName = 'Supporters';
    publish.mockResolvedValue({ deviationId: 'stash-1', url: '' });
    world.queue = 'down';
    await runScheduler();
    expect(world.subscriptionJobs).toHaveLength(1);

    world.queue = 'up';
    wait(10);
    await recover();

    expect(findPost('post')).toMatchObject({ status: 'draft', stashItemId: 'stash-1' });
    expect(publish).toHaveBeenCalledOnce();
  });

  it('returns a draft that Sta.sh refused, with the reason on its subscription', async () => {
    addPost('post');
    Object.assign(world.automations[0], {
      kind: 'subscription',
      subscriptionDryRun: true,
      subscriptionTierName: 'Supporters',
    });
    publish.mockRejectedValue(Object.assign(new Error('Title too long'), { status: 400 }));

    await runScheduler();
    wait(1);
    await runDueJobs();

    expect(findPost('post')).toMatchObject({
      status: 'draft',
      stashOnly: false,
      scheduledAt: null,
    });
    expect(world.subscriptionJobs).toMatchObject([
      { status: 'failed', errorMessage: 'Title too long' },
    ]);
  });

  describe.each(['started', 'unknown'])('a draft with a %s file', (publishState) => {
    it('is not picked by a publishing automation', async () => {
      addPost('post', { files: [{ id: 'file-post', publishState }] });

      await runScheduler();

      expect(findPost('post').status).toBe('draft');
      expect(world.jobs.size).toBe(0);
    });

    it.each([
      ['staged', '900', true],
      ['staged', '900', false],
      ['not yet staged', null, true],
    ])('is not picked by a subscription automation when %s', async (_name, stashItemId, dryRun) => {
      Object.assign(world.automations[0], {
        kind: 'subscription',
        subscriptionDryRun: dryRun,
        subscriptionTierName: 'Supporters',
      });
      const dryRunDone = { targetTierName: 'Supporters', dryRun: true, status: 'completed' };
      addPost('post', {
        stashItemId,
        files: [{ id: 'file-post', publishState }],
        subscriptionQueues: dryRun ? [] : [{ ...dryRunDone, targetTierNames: ['Supporters'] }],
      });

      await runScheduler();

      expect(world.subscriptionJobs).toHaveLength(0);
      expect(findPost('post').status).toBe('draft');
    });
  });

  it('publishes a "Publish now" whose job was never queued', async () => {
    const now = new Date();
    addPost('post', { status: 'publishing', scheduledAt: now, actualPublishAt: now });

    wait(10);
    await recover();

    expect(findPost('post').status).toBe('published');
    expect(publish).toHaveBeenCalledOnce();
  });

  it.each(['scheduled', 'publishing'])(
    'publishes a %s post again after the worker died holding its lock',
    async (status) => {
      const now = new Date();
      addPost('post', {
        status,
        scheduledAt: now,
        actualPublishAt: now,
        executionLockId: 'dead-worker',
        executionLockedAt: now,
      });
      const data = { deviationId: 'post', userId: 'artist', uploadMode: 'single' };
      world.jobs.set('deviation-post', {
        state: 'active',
        runAt: 0,
        attemptsMade: 0,
        stalls: 0,
        data,
      });

      // BullMQ hands the job out again once the dead worker's claim on it expires
      wait(20);
      expect(await runJob('deviation-post')).toMatchObject({ alreadyRunning: true });
      await recover();
      expect(publish).not.toHaveBeenCalled();

      wait(10);
      await recover();

      expect(findPost('post').status).toBe('published');
      expect(publish).toHaveBeenCalledOnce();
    }
  );

  it('recovers a post behind 100 older ones of an account waiting for a reconnect', async () => {
    world.users.blocked = { id: 'blocked', deviantArtAuthState: 'reauth_required' };
    const older = new Date(Date.now() - 60 * MINUTE);
    for (let i = 0; i < 100; i++) {
      addPost(`blocked-${i}`, {
        userId: 'blocked',
        status: 'scheduled',
        scheduledAt: older,
        actualPublishAt: older,
      });
    }
    const due = new Date(Date.now() - 10 * MINUTE);
    addPost('post', { status: 'scheduled', scheduledAt: due, actualPublishAt: due });

    await recover();

    expect(findPost('post').status).toBe('published');
    expect([...world.jobs.keys()]).toEqual(['deviation-post']);
  });
});

describe('posts that cannot be published right away', () => {
  const start = new Date('2030-01-01T10:00:00Z').getTime();
  const LOCK_MINUTES = 10;

  beforeEach(() => {
    vi.useFakeTimers({ now: start });
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    publish.mockReset();
    world.jobs.clear();
    Object.assign(world, { posts: [], commitFails: false, queue: 'up' });
    world.users = { artist: { id: 'artist', deviantArtAuthState: 'active' } };
    const now = new Date();
    addPost('post', { status: 'scheduled', scheduledAt: now, actualPublishAt: now });
    queueJob();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function queueJob() {
    world.jobs.set('deviation-post', {
      state: 'delayed',
      runAt: Date.now(),
      attemptsMade: 0,
      stalls: 0,
      data: { deviationId: 'post', userId: 'artist', uploadMode: 'single' },
    });
  }

  /** Let the minutes pass with the publisher and its recovery job running. */
  async function live(minutes: number) {
    const { runPastDueRecovery } = await import('./past-due-recovery.js');
    for (let minute = 1; minute <= minutes; minute++) {
      for (const [id, job] of world.jobs) {
        if (job.state === 'delayed' && job.runAt <= Date.now()) {
          void runJob(id);
          await vi.advanceTimersByTimeAsync(0);
        } else if (job.state === 'active' && Date.now() - job.startedAt > LOCK_MINUTES * MINUTE) {
          // Its worker died: BullMQ hands it out twice more, then fails it unrun
          job.stalls += 1;
          if (job.stalls > 2) job.state = 'failed';
          else Object.assign(job, { state: 'delayed', runAt: Date.now() });
        }
      }
      if (minute % 10 === 0) await runPastDueRecovery();
      wait(1);
    }
  }

  const httpError = (status: number, retryAfter?: string) =>
    Object.assign(new Error(`HTTP ${status}`), { status, retryAfter });
  const succeed = async () => ({ deviationId: 'da-1', url: 'https://example.com/1' });
  const elapsedMinutes = () => (Date.now() - start) / MINUTE;

  it('waits out a long rate limit, however often it comes, and publishes once', async () => {
    const attempts: number[] = [];
    publish.mockImplementation(async () => {
      attempts.push(elapsedMinutes());
      if (attempts.length <= 9) throw httpError(429, '2700');
      return succeed();
    });

    await live(44);
    // Recovery ran four times while the job was waiting and did not touch it
    expect(publish).toHaveBeenCalledOnce();
    expect(world.jobs.get('deviation-post')).toMatchObject({ state: 'delayed', attemptsMade: 0 });
    expect(findPost('post')).toMatchObject({ executionLockId: null, retryCount: 0 });

    await live(8 * 45 + 10);
    expect(attempts).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((wake) => wake * 45));
    expect(findPost('post')).toMatchObject({ status: 'published', retryCount: 1 });
  });

  it.each([
    ['503s', () => httpError(503)],
    ['failed connections', () => new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })],
    ['failed token refreshes', () => Object.assign(new Error('x'), { code: 'TOKEN_REFRESH_BUSY' })],
  ])('survives half an hour of %s', async (_name, error) => {
    publish.mockImplementation(async () => {
      if (elapsedMinutes() < 30) throw error();
      return succeed();
    });

    await live(60);

    expect(findPost('post').status).toBe('published');
  });

  it('gives up with the reason when the outage does not end', async () => {
    publish.mockRejectedValue(httpError(503));

    await live(29);
    expect(findPost('post').status).toBe('scheduled');
    await live(120);

    expect(publish).toHaveBeenCalledTimes(6);
    expect(findPost('post')).toMatchObject({
      status: 'failed',
      scheduledAt: null,
      errorMessage: 'HTTP 503',
    });
  });

  it('leaves a failed post alone until the artist retries it', async () => {
    publish.mockRejectedValue(httpError(503));
    await live(150);
    expect(findPost('post').status).toBe('failed');
    publish.mockReset().mockImplementation(succeed);
    world.automations = [publishingAutomation()];

    await runScheduler();
    await live(24 * 60);
    expect(findPost('post').status).toBe('failed');
    expect(publish).not.toHaveBeenCalled();

    // What Retry saves
    const now = new Date();
    const dates = { scheduledAt: now, actualPublishAt: now };
    Object.assign(findPost('post'), { status: 'publishing', retryCount: 0, ...dates });
    queueJob();
    await live(2);
    expect(findPost('post')).toMatchObject({ status: 'published', deviationId: 'da-1' });
    expect(publish).toHaveBeenCalledOnce();
  });

  it('keeps counting, and waiting longer, when the job is lost between tries', async () => {
    const attempts: number[] = [];
    publish.mockImplementation(async () => {
      attempts.push(elapsedMinutes());
      throw httpError(503);
    });

    for (let hour = 0; hour < 12; hour++) {
      await live(12);
      world.jobs.clear();
      await live(48);
    }

    expect(attempts).toHaveLength(6);
    expect(attempts[5] - attempts[4]).toBeGreaterThanOrEqual(16);
    expect(findPost('post').status).toBe('failed');
  });

  it('stops a post whose worker dies every time', async () => {
    publish.mockImplementation(() => new Promise(() => {}));

    await live(24 * 60);

    expect(publish).toHaveBeenCalledTimes(7);
    expect(findPost('post')).toMatchObject({
      status: 'failed',
      scheduledAt: null,
      executionLockId: null,
      errorMessage: expect.stringContaining('7 tries that did not finish'),
    });
    expect(['active', 'delayed']).not.toContain(world.jobs.get('deviation-post')?.state);
  });
});
