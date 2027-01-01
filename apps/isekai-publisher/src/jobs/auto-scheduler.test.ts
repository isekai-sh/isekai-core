/**
 * What a run does to images, on an in-memory database. When runs happen, two publishers and the
 * forecast are tested on a real one: engine.postgres.test.ts and schedules.postgres.test.ts.
 */
import cron from 'node-cron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryEngine, Row } from '../test-helpers/memory-db.js';

const world = vi.hoisted(
  (): MemoryEngine => ({
    posts: [],
    users: {},
    automations: [],
    logs: [],
    occurrences: [],
    jobs: [],
  })
);
const queue = vi.hoisted(() => ({ scheduleDeviation: vi.fn() }));
vi.mock('../db/index.js', async () => {
  const { memoryEngine } = await import('../test-helpers/memory-db.js');
  return { prisma: memoryEngine(world) };
});
vi.mock('../queues/deviation-publisher.js', () => queue);
vi.mock('node-cron', () => ({ default: { schedule: vi.fn() } }));

import { prisma } from '../db/index.js';
import { runAutoScheduler, startAutoScheduler } from './auto-scheduler.js';

const NOW = new Date('2027-01-01T04:00:00Z'); // Friday, 11:00 WIB

function addImage(id: string, fields: Row = {}): Row {
  const image = {
    id,
    userId: 'artist',
    title: id,
    status: 'draft',
    scheduledAt: null,
    actualPublishAt: null,
    stashItemId: null,
    stashOnly: false,
    executionLockId: null,
    executionVersion: 0,
    curationStatus: 'curated',
    uploadMode: 'single',
    description: null,
    tags: [],
    isMature: false,
    allowFreeDownload: true,
    addWatermark: false,
    displayResolution: 0,
    files: [{ id: `${id}-file`, publishState: 'pending' }],
    createdAt: new Date(world.posts.length),
    ...fields,
  };
  world.posts.push(image);
  return image;
}

function addAutomation(posts: number, fields: Row = {}): Row {
  const id = `automation-${world.automations.length}`;
  const automation = {
    id,
    userId: 'artist',
    enabled: true,
    kind: 'publishing',
    draftSelectionMethod: 'fifo',
    stashOnlyByDefault: false,
    jitterMinSeconds: 0,
    jitterMaxSeconds: 0,
    isExecuting: false,
    lastExecutionLock: null,
    runNowPosts: null,
    runNowLogId: null,
    autoAddToSaleQueue: false,
    saleQueuePresetId: null,
    subscriptionTierId: null,
    subscriptionTierName: null,
    subscriptionTargetTierNames: [],
    defaultValues: [],
    sortOrder: world.automations.length,
    scheduleRules: [
      {
        id: `${id}-rule`,
        automationId: id,
        type: 'fixed_time',
        timeOfDay: '11:00',
        deviationsPerInterval: posts,
        enabled: true,
        nextRunAt: NOW,
        nextRunTimezone: 'Asia/Jakarta',
        updatedAt: NOW,
      },
    ],
    ...fields,
  };
  world.automations.push(automation);
  return automation;
}

const TALL = {
  kind: 'subscription',
  subscriptionTierName: 'Tall',
  subscriptionTargetTierNames: ['Tall'],
};
const addValue = (fieldName: string, value: unknown, applyIfEmpty = true) => ({
  fieldName,
  value,
  applyIfEmpty,
});
const scheduled = () =>
  world.posts.filter(({ status }) => status === 'scheduled').map(({ id }) => id);
const post = (id: string) => world.posts.find((image) => image.id === id)!;

describe('auto-scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    process.env.TZ = 'Asia/Jakarta';
    for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockReturnValue();
    for (const list of ['posts', 'automations', 'logs', 'occurrences', 'jobs'] as const) {
      world[list].length = 0;
    }
    world.users = {};
    queue.scheduleDeviation.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('checks every minute, and half a minute after the start', async () => {
    addImage('image');
    addAutomation(1);
    startAutoScheduler();
    expect(cron.schedule).toHaveBeenCalledWith('* * * * *', expect.any(Function));
    vi.setSystemTime(NOW);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(scheduled()).toEqual(['image']);
  });

  describe('which images', () => {
    it.each([
      ['fifo', ['old', 'new', 'old-unseen']],
      ['lifo', ['new', 'old', 'new-unseen']],
    ])('takes them by age (%s), those nobody has looked at last', async (method, expected) => {
      addImage('old-unseen', { curationStatus: null, ingestSource: 'direct_to_draft' });
      addImage('old');
      addImage('new', { curationStatus: null, ingestSource: null });
      addImage('new-unseen', { curationStatus: 'uncurated' });
      addAutomation(3, { draftSelectionMethod: method });
      await runAutoScheduler();
      expect(scheduled().sort()).toEqual([...expected].sort());
      expect(world.logs).toMatchObject([{ scheduledCount: 3, outcome: 'done' }]);
    });

    it('chooses at random, but first what somebody has looked at', async () => {
      for (let index = 0; index < 20; index++) addImage(`seen-${index}`);
      addImage('unseen', { curationStatus: 'uncurated' });
      addAutomation(20, { draftSelectionMethod: 'random' });
      await runAutoScheduler();
      expect(scheduled()).toHaveLength(20);
      expect(post('unseen').status).toBe('draft');
      const order = queue.scheduleDeviation.mock.calls.map(([id]) => id);
      expect(order).not.toEqual(Array.from({ length: 20 }, (_, index) => `seen-${index}`));
    });

    it.each([
      ['a private copy', { stashItemId: '1' }],
      ['a file that may be live', { files: [{ publishState: 'unknown' }] }],
      ['no file', { files: [] }],
      ['another state', { status: 'failed' }],
    ])('leaves an image with %s alone', async (_name, fields) => {
      addImage('image', fields);
      addAutomation(1);
      await runAutoScheduler();
      expect(scheduled()).toEqual([]);
      expect(world.logs).toMatchObject([{ outcome: 'nothing', reasonCode: 'no_images' }]);
    });
  });

  describe('what it changes', () => {
    it('fills in what is missing, always sets what it should, and protects what is for sale', async () => {
      addImage('empty');
      addImage('full', { description: 'Mine', tags: ['own'], displayResolution: 3 });
      addAutomation(2, {
        autoAddToSaleQueue: true,
        saleQueuePresetId: 'preset',
        defaultValues: [
          addValue('description', 'Default'),
          addValue('tags', ['default']),
          addValue('isMature', true, false),
        ],
      });
      await runAutoScheduler();
      const sold = { addWatermark: true, allowFreeDownload: false, isMature: true };
      expect(post('empty')).toMatchObject({
        ...sold,
        description: 'Default',
        tags: ['default'],
        displayResolution: 8,
        stashOnly: false,
      });
      expect(post('full')).toMatchObject({
        ...sold,
        description: 'Mine',
        tags: ['own'],
        displayResolution: 3,
      });
    });

    it('uploads only privately if the automation says so', async () => {
      addImage('image');
      addAutomation(1, { stashOnlyByDefault: true });
      await runAutoScheduler();
      expect(post('image')).toMatchObject({ status: 'scheduled', stashOnly: true });
    });

    it('chooses a random delay within the limits', async () => {
      addImage('image');
      addAutomation(1, { jitterMinSeconds: 60, jitterMaxSeconds: 300 });
      vi.spyOn(Math, 'random').mockReturnValue(0.999);
      await runAutoScheduler();
      const at = new Date(NOW.getTime() + 300_000);
      expect(post('image')).toMatchObject({
        scheduledAt: NOW,
        jitterSeconds: 300,
        actualPublishAt: at,
        automationId: 'automation-0',
        automationRunId: 'log-1',
      });
      expect(queue.scheduleDeviation).toHaveBeenCalledWith('image', 'artist', at, 'single');
    });
  });

  describe('for subscribers', () => {
    it('sends checked copies first, then checks other copies, then uploads fresh images', async () => {
      addImage('fresh');
      addImage('copy', { stashItemId: '1' });
      addImage('checked', { stashItemId: '2' });
      world.jobs.push({
        id: 'check',
        deviationId: 'checked',
        targetTierName: 'Tall',
        targetTierNames: ['Tall'],
        dryRun: true,
        status: 'completed',
      });
      addAutomation(3, TALL);
      await runAutoScheduler();
      expect(world.jobs.slice(1)).toMatchObject([
        { deviationId: 'checked', dryRun: false },
        { deviationId: 'copy', dryRun: true },
        { deviationId: 'fresh', dryRun: true },
      ]);
      expect(scheduled()).toEqual(['fresh']);
      expect(post('fresh').stashOnly).toBe(true);
      expect(world.logs).toMatchObject([{ outcome: 'done', reasonCode: 'helper_silent' }]);
    });

    it.each(['pending', 'processing', 'failed', 'needs_attention'])(
      'takes the next image when the oldest has a %s job',
      async (status) => {
        addImage('stuck', { stashItemId: '1' });
        world.jobs.push({ id: 'job', deviationId: 'stuck', dryRun: true, status });
        addImage('next');
        addAutomation(1, TALL);
        await runAutoScheduler();
        expect(world.jobs).toHaveLength(2);
        expect(world.jobs[1]).toMatchObject({ deviationId: 'next' });
      }
    );
  });

  describe('when something goes wrong', () => {
    const failFor = (...ids: string[]) => {
      const find = prisma.deviation.findUnique;
      return vi.spyOn(prisma.deviation, 'findUnique').mockImplementation(((query: any) => {
        if (ids.includes(query.where.id)) return Promise.reject(new Error('Broken row'));
        return find(query);
      }) as any);
    };

    it('goes on with the next image after one that cannot be taken', async () => {
      for (const id of ['broken', 'good']) addImage(id);
      addAutomation(1);
      failFor('broken');
      await runAutoScheduler();
      expect(scheduled()).toEqual(['good']);
      expect(world.logs).toMatchObject([{ outcome: 'done', reasonCode: null }]);
    });

    it('stops after three in a row, so an outage does not walk through all images', async () => {
      for (const id of ['1', '2', '3', '4']) addImage(id);
      addAutomation(1);
      failFor('1', '2', '3');
      await runAutoScheduler();
      expect(scheduled()).toEqual([]);
      expect(world.logs).toMatchObject([{ outcome: 'nothing', reasonCode: 'other' }]);
    });

    it('skips an automation that is running and goes on with the others', async () => {
      addImage('image');
      addAutomation(1, { isExecuting: true, lastExecutionLock: NOW });
      addAutomation(1);
      await runAutoScheduler();
      expect(post('image').automationId).toBe('automation-1');
      expect(world.automations[1].isExecuting).toBe(false);
    });

    it('does the rest when one step fails', async () => {
      addImage('image');
      addAutomation(1);
      vi.spyOn(prisma.user, 'findMany').mockRejectedValue(new Error('No answer'));
      await runAutoScheduler();
      expect(scheduled()).toEqual(['image']);
    });
  });

  it('takes nothing and says so while posting is paused', async () => {
    addImage('image');
    addAutomation(1);
    world.users.artist = { postingPausedAt: NOW };
    await runAutoScheduler();
    expect(scheduled()).toEqual([]);
    expect(world.logs).toMatchObject([
      { outcome: 'skipped', reasonCode: 'paused', requestedCount: 1, scheduledCount: 0 },
    ]);
  });
});
