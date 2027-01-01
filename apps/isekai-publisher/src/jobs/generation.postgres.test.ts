/**
 * Generators on a real Postgres and a local stand-in for ComfyUI.
 * Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-publisher exec vitest run generation.postgres
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeComfy } from '../../../../packages/shared/src/test-helpers/fake-comfy.js';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) Object.assign(process.env, { DATABASE_URL: url, REDIS_URL: 'redis://localhost:1' });
  return url;
});

vi.mock('bullmq', () => ({
  DelayedError: class extends Error {},
  Queue: class {
    on() {}
    getJob = async () => null;
    add = async () => {};
  },
  Worker: class {
    on() {}
  },
}));
vi.mock('ioredis', () => ({
  Redis: class {
    on() {}
  },
}));

const MINUTE = 60_000;
const workflow = { upload: { class_type: 'IsekaiUpload', inputs: {} } };

describe.skipIf(!databaseUrl)('generators', () => {
  let comfy: Awaited<ReturnType<typeof startFakeComfy>>;
  let prisma: any;
  let scheduler: typeof import('./generation-scheduler.js');
  let history: typeof import('./generation-history.js');
  let queue: typeof import('../queues/generation.js');
  let now: Date;

  /** Everything the publisher does in one pass, `minutes` after the last one. */
  async function pass(minutes = 1) {
    now = new Date(now.getTime() + minutes * MINUTE);
    vi.setSystemTime(now);
    await scheduler.runGenerationScheduler(now);
    for (;;) {
      const before = comfy.prompts.length;
      const queued = await prisma.generationRun.findMany({ where: { status: 'queued' } });
      for (const run of queued) {
        const job = { data: { runId: run.id }, moveToDelayed: async () => {} };
        await queue.dispatchRun(job as never).catch(() => {});
      }
      await scheduler.runGenerationMonitor(now);
      if (comfy.prompts.length === before) return;
    }
  }
  const load = async () => {
    scheduler = await import('./generation-scheduler.js');
    history = await import('./generation-history.js');
    queue = await import('../queues/generation.js');
  };
  const recipe = () => prisma.generationRecipe.findUnique({ where: { id: 'refill' } });
  const connection = () => prisma.comfyConnection.findUnique({ where: { id: 'gpu' } });
  const statuses = async () =>
    (await prisma.generationRun.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map(
      (run: { status: string }) => run.status
    );
  const addRun = (id: string, fields: object = {}) =>
    prisma.generationRun.create({
      data: {
        id,
        userId: 'artist',
        recipeId: 'refill',
        outputKey: `${id}:0`,
        trigger: 'inventory',
        workflowHash: 'hash',
        workflowVersion: 1,
        outputPolicy: 'direct_to_draft',
        ...fields,
      },
    });

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    await load();
  });
  beforeEach(async () => {
    comfy = await startFakeComfy();
    vi.useFakeTimers({ toFake: ['Date'] });
    now = new Date('2027-01-01T00:00:00Z');
    vi.setSystemTime(now);
    await prisma.$executeRawUnsafe('TRUNCATE users CASCADE');
    await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'artist',
        username: 'artist',
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: now,
        refreshTokenExpiresAt: now,
      },
    });
    await prisma.comfyConnection.create({
      data: { id: 'gpu', userId: 'artist', name: 'GPU', baseUrl: comfy.url },
    });
    await prisma.generationWorkflow.create({
      data: { userId: 'artist', workflowHash: 'hash', workflow },
    });
    await prisma.generationRecipe.create({
      data: {
        id: 'refill',
        userId: 'artist',
        connectionId: 'gpu',
        name: 'Refill',
        enabled: true,
        workflow,
        workflowHash: 'hash',
        triggerMode: 'inventory',
        outputPolicy: 'direct_to_draft',
        lowWatermark: 5,
        targetStock: 1,
        cooldownMinutes: 1,
      },
    });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await comfy.close();
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users CASCADE');
    await prisma.$disconnect();
  });

  it('pauses after three failures in a row with different errors, also across a restart', async () => {
    comfy.answerWith([{ error: 'bad int' }, { error: 'disk full' }], { error: 'bad int' });

    await pass();
    expect(comfy.prompts).toHaveLength(1);
    await pass(4);
    expect(comfy.prompts).toHaveLength(1); // Waits 5 minutes after the first failure
    await pass(1);
    expect(comfy.prompts).toHaveLength(2);
    await pass(29);
    expect(comfy.prompts).toHaveLength(2); // and 30 after the second
    await pass(1);
    expect(comfy.prompts).toHaveLength(3);
    expect(await recipe()).toMatchObject({
      consecutiveFailures: 3,
      pausedAt: now,
      pauseReason: 'The last 3 runs failed. Last error: bad int',
    });

    vi.resetModules();
    await load();
    for (let day = 0; day < 3; day += 1) await pass(24 * 60);
    expect(comfy.prompts).toHaveLength(3);
  });

  it('starts counting again after a completed run', async () => {
    const error = { error: 'bad int' };
    comfy.answerWith([error, error, 'success', error, error]);
    for (let run = 0; run < 5; run += 1) await pass(31);

    expect(await statuses()).toEqual(['failed', 'failed', 'completed', 'failed', 'failed']);
    expect(await recipe()).toMatchObject({ consecutiveFailures: 2, pausedAt: null });
  });

  it('cancels the rest of a batch when it pauses', async () => {
    await prisma.generationRecipe.update({ where: { id: 'refill' }, data: { targetStock: 10 } });
    comfy.answerWith([], { error: 'bad int' });

    await pass();
    expect(comfy.prompts).toHaveLength(1);
    await pass(5);
    await pass(30);

    expect(comfy.prompts).toHaveLength(3);
    const all = await statuses();
    expect(all.filter((status: string) => status === 'failed')).toHaveLength(3);
    expect(all.filter((status: string) => status === 'cancelled')).toHaveLength(7);
  });

  it('counts two runs that fail at the same moment as two', async () => {
    const { finishGenerationRun } = await import('@isekai/shared');
    await addRun('one', { status: 'submitted' });
    await addRun('two', { status: 'submitted' });
    await Promise.all(
      ['one', 'two'].map((id) =>
        prisma.$transaction((tx: any) =>
          finishGenerationRun(
            tx,
            { id, recipeId: 'refill', where: { status: 'submitted' } },
            { status: 'failed', errorMessage: 'bad int', countsAsFailure: true }
          )
        )
      )
    );
    expect((await recipe()).consecutiveFailures).toBe(2);
  });

  it('creates nothing while ComfyUI is offline and one batch when it returns', async () => {
    await comfy.goOffline();
    await pass();
    const offlineSince = now;
    for (let hour = 0; hour < 5; hour += 1) await pass(60);

    expect(await statuses()).toEqual([]);
    expect(await connection()).toMatchObject({
      unreachableSince: offlineSince,
      lastError: 'Connection refused (ECONNREFUSED)',
    });

    await comfy.goOnline();
    await pass();
    expect(comfy.prompts).toHaveLength(1);
    expect(await connection()).toMatchObject({
      unreachableSince: null,
      lastError: null,
      lastOkAt: now,
    });
    expect((await recipe()).consecutiveFailures).toBe(0);
  });

  it('ends waiting runs after the time limit offline, without blaming the workflow', async () => {
    comfy.answerWith([], 'running');
    await addRun('sent');
    await addRun('waiting');
    await pass();
    expect(comfy.prompts).toEqual(['sent']);

    await comfy.goOffline();
    await pass(1);
    await pass(178);
    expect(await statuses()).toEqual(['submitted', 'queued']);
    await pass(2);
    expect(await statuses()).toEqual(['timed_out', 'timed_out']);
    expect(await recipe()).toMatchObject({ consecutiveFailures: 0, pausedAt: null });

    comfy.forget();
    await comfy.goOnline();
    comfy.answerWith([]);
    await pass(5);
    expect(comfy.prompts).toHaveLength(2); // One new run, not the two that ended
  });

  it('asks again before it ends runs on an old offline mark', async () => {
    await addRun('waiting');
    await prisma.comfyConnection.update({
      where: { id: 'gpu' },
      data: { unreachableSince: new Date(now.getTime() - 24 * 60 * MINUTE), lastError: 'x' },
    });
    await prisma.generationRun.updateMany({
      data: { createdAt: new Date(now.getTime() - 24 * 60 * MINUTE) },
    });
    await scheduler.endRunsOfOfflineServers(now);
    expect(await statuses()).toEqual(['queued']);
  });

  it('keeps a long queue waiting for its turn on a server that answers', async () => {
    comfy.answerWith([], 'running');
    await addRun('first');
    await addRun('second');
    await pass();
    await pass(179);
    expect(await statuses()).toEqual(['submitted', 'queued']);
  });

  it('counts a run that ComfyUI never finishes', async () => {
    comfy.answerWith([], 'running');
    await pass();
    await pass(180);
    expect(await statuses()).toEqual(['timed_out']);
    expect((await recipe()).consecutiveFailures).toBe(1);
  });

  it('sends a retry as a new prompt although ComfyUI remembers the old error', async () => {
    comfy.answerWith([{ error: 'disk full' }]);
    await addRun('run', { trigger: 'manual' });
    await pass(0);
    expect(await statuses()).toContain('failed');

    await prisma.generationRun.update({
      where: { id: 'run' },
      data: { status: 'queued', attempt: 2, comfyPromptId: null },
    });
    await pass(0);

    expect(comfy.prompts).toHaveLength(2);
    expect(comfy.prompts[1]).not.toBe(comfy.prompts[0]);
    expect(await prisma.generationRun.findUnique({ where: { id: 'run' } })).toMatchObject({
      status: 'completed',
      comfyPromptId: comfy.prompts[1],
    });
  });

  it('finds the result of a submission whose reply was lost', async () => {
    await addRun('run', { attempt: 2, trigger: 'manual' });
    await pass(0);
    expect(comfy.prompts).toHaveLength(1);
    await prisma.generationRun.update({
      where: { id: 'run' },
      data: { status: 'queued', comfyPromptId: null, submittedAt: null },
    });
    await pass(0);
    expect(comfy.prompts).toHaveLength(1);
    expect(await statuses()).toEqual(['completed']);
  });

  it('gives up on a workflow that restarts ComfyUI every time', async () => {
    comfy.answerWith([], 'running');
    await addRun('run');
    for (let restart = 0; restart < 8; restart += 1) {
      await pass();
      comfy.forget();
    }
    expect(new Set(comfy.prompts).size).toBe(comfy.prompts.length);
    expect(await prisma.generationRun.findUnique({ where: { id: 'run' } })).toMatchObject({
      status: 'failed',
      attempt: 3,
    });
    expect((await recipe()).consecutiveFailures).toBe(1);
  });

  it('stores the workflow of 100 runs once', async () => {
    await prisma.generationRecipe.update({ where: { id: 'refill' }, data: { targetStock: 100 } });
    await scheduler.runGenerationScheduler(now);
    expect(await prisma.generationRun.count()).toBe(100);
    expect(await prisma.generationWorkflow.count()).toBe(1);
  });

  it('prunes old runs without a result, and never one with a post', async () => {
    const old = new Date(now.getTime() - 31 * 24 * 60 * MINUTE);
    const recent = new Date(now.getTime() - 29 * 24 * 60 * MINUTE);
    await prisma.generationWorkflow.create({
      data: { userId: 'artist', workflowHash: 'unused', workflow },
    });
    await prisma.generationRun.createMany({
      data: Array.from({ length: 1_200 }, (_, index) => ({
        id: `bulk-${index}`,
        userId: 'artist',
        recipeId: 'refill',
        outputKey: `bulk-${index}:0`,
        trigger: 'inventory',
        status: 'failed',
        workflowHash: 'unused',
        workflowVersion: 1,
        outputPolicy: 'direct_to_draft',
        updatedAt: old,
      })),
    });
    for (const status of ['failed', 'timed_out', 'cancelled', 'completed', 'queued']) {
      await addRun(`old-${status}`, { status, updatedAt: old });
      await addRun(`recent-${status}`, { status, updatedAt: recent });
    }
    await addRun('with-post', { status: 'failed', updatedAt: old });
    await prisma.deviation.create({
      data: { id: 'post', userId: 'artist', title: 'Post', generationRunId: 'with-post' },
    });

    expect(await history.pruneGenerationHistory(now)).toBe(1_203);

    const left = await prisma.generationRun.findMany({ select: { id: true } });
    expect(left.map((run: { id: string }) => run.id).sort()).toEqual([
      'old-completed',
      'old-queued',
      'recent-cancelled',
      'recent-completed',
      'recent-failed',
      'recent-queued',
      'recent-timed_out',
      'with-post',
    ]);
    const workflows = await prisma.generationWorkflow.findMany();
    expect(workflows.map((row: { workflowHash: string }) => row.workflowHash)).toEqual(['hash']);
  });
});
