/**
 * Scheduler, recovery and publisher core together, on an in-memory database and queue:
 * whatever happens between scheduling a post and queueing it, it is published once.
 */
import { publishDeviationJob } from '@isekai/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;

const world = vi.hoisted(() => ({
  posts: [] as Row[],
  users: {} as Record<string, Row>,
  automations: [] as Row[],
  subscriptionJobs: [] as Row[],
  commitFails: false,
  jobs: new Map<string, { state: string; runAt: number; data: Row }>(),
  queue: 'up' as 'up' | 'down' | 'hangs',
}));

/** The part of Prisma's filter language these jobs use. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return condition.some((option: Row) => matches(row, option));
    if (key === 'AND') return condition.every((option: Row) => matches(row, option));
    if (key === 'user') return matches(world.users[row.userId], condition);
    const value = row[key] ?? null;
    if (condition === null || typeof condition !== 'object') return value === condition;
    if ('in' in condition) return condition.in.includes(value);
    if ('not' in condition) return value !== condition.not;
    if ('lt' in condition) return value !== null && value < condition.lt;
    if ('some' in condition)
      return (value ?? []).some((item: Row) => matches(item, condition.some));
    if ('none' in condition) {
      return !(value ?? []).some((item: Row) => matches(item, condition.none));
    }
    throw new Error(`Unsupported filter on ${key}`);
  });
}

function assign(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    row[key] = value?.increment ? row[key] + value.increment : value;
  }
}

vi.mock('../db/index.js', () => {
  const deviation = {
    findMany: async ({ where, take, orderBy }: Row) => {
      const [field] = Object.keys(orderBy ?? { id: 'asc' });
      return world.posts
        .filter((post) => matches(post, where))
        .sort((a, b) => (a[field] > b[field] ? 1 : -1))
        .slice(0, take)
        .map((post) => ({ ...post }));
    },
    findFirst: async ({ where }: Row) => {
      const post = world.posts.find((row) => matches(row, where));
      return post ? { ...post, user: world.users[post.userId] } : null;
    },
    updateMany: async ({ where, data }: Row) => {
      const found = world.posts.filter((post) => matches(post, where));
      found.forEach((post) => assign(post, data));
      return { count: found.length };
    },
    update: async ({ where, data }: Row) => {
      assign(world.posts.find((post) => matches(post, where))!, data);
    },
  };
  const prisma: Row = {
    deviation,
    user: { findUnique: async ({ where }: Row) => world.users[where.id] ?? null },
    automation: {
      findMany: async () => world.automations,
      updateMany: async () => ({ count: 1 }),
      update: async () => ({}),
    },
    automationExecutionLog: { findFirst: async () => null, create: async () => ({}) },
    subscriptionQueue: {
      create: async ({ data }: Row) => void world.subscriptionJobs.push(data),
      updateMany: async () => ({ count: 0 }),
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
          attemptsMade: 0,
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
      data: { deviationId, userId, uploadMode },
    });
  },
}));

const MINUTE = 60_000;
const publish = vi.fn();

const wait = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);

async function runJob(id: string) {
  const { prisma } = await import('../db/index.js');
  const job = world.jobs.get(id)!;
  const log = { info() {}, warn() {}, error() {} };
  const result = await publishDeviationJob(
    { id, data: job.data, attemptsMade: 0, opts: { attempts: 7 } } as any,
    {
      prisma,
      logger: { createJobLogger: () => log },
      rateLimiter: {
        shouldAllowRequest: async () => ({ allowed: true }),
        recordSuccess: async () => {},
      },
      metricsCollector: { recordJobStart() {}, recordJobSuccess() {} },
      CircuitBreaker: { shouldAllowRequest: async () => true },
      withCircuitBreaker: (_key, operation) => operation(),
      publishToDeviantArt: publish,
      queueStorageCleanup: async () => {},
      errorCategorizer: {},
    }
  );
  job.state = 'completed';
  return result;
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
    world.automations = [
      {
        id: 'automation',
        userId: 'artist',
        kind: 'publishing',
        draftSelectionMethod: 'fifo',
        jitterMinSeconds: 0,
        jitterMaxSeconds: 0,
        user: { id: 'artist', timezone: 'UTC' },
        scheduleRules: [{ id: 'rule', type: 'fixed_interval', intervalMinutes: 60 }],
        defaultValues: [],
      },
    ];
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
      addPost('post');
      world.queue = queue;
      const run = runScheduler();
      // A queue that never answers leaves the same state behind as a crash at this point
      if (queue === 'down') await run;
      else await vi.advanceTimersByTimeAsync(0);
      expect(findPost('post').status).toBe('scheduled');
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
      world.jobs.set('deviation-post', { state: 'active', runAt: 0, data });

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
