import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '../test-helpers/memory-db.js';

const world = vi.hoisted(() => ({ posts: [] as Row[], users: {}, schedule: vi.fn() }));
vi.mock('../db/index.js', async () => {
  const { memoryDeviations } = await import('../test-helpers/memory-db.js');
  return { prisma: { deviation: memoryDeviations(world) } };
});
vi.mock('../queues/deviation-publisher.js', () => ({ scheduleDeviation: world.schedule }));

import { refreshOutdatedStashItems } from './stash-refresh.js';

const MINUTE = 60_000;

function addDraft(fields: Row = {}, file: Row = {}) {
  const post = {
    id: 'draft',
    userId: 'artist',
    status: 'draft',
    scheduledAt: null,
    executionLockId: null,
    stashItemId: '900',
    stashOnly: false,
    uploadMode: 'single',
    updatedAt: new Date(Date.now() - 5 * MINUTE),
    files: [{ id: 'file', stashItemId: '900', stashOutdated: true, ...file }],
    subscriptionQueues: [{ status: 'pending' }],
    ...fields,
  };
  world.posts.push(post);
  return post;
}

describe('refreshOutdatedStashItems', () => {
  beforeEach(() => {
    world.posts.length = 0;
    world.schedule.mockReset();
  });

  it('uploads an edited draft again while it waits for its subscriber submission', async () => {
    const draft = addDraft();

    await refreshOutdatedStashItems();

    expect(draft).toMatchObject({ status: 'scheduled', stashOnly: true, stashItemId: '900' });
    expect(world.schedule).toHaveBeenCalledWith('draft', 'artist', draft.scheduledAt, 'single');
  });

  it('leaves the draft to past-due recovery when the queue is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    world.schedule.mockRejectedValue(new Error('Queue is down'));
    const draft = addDraft();

    await refreshOutdatedStashItems();

    expect(draft).toMatchObject({ status: 'scheduled', actualPublishAt: expect.any(Date) });
  });

  it.each<[string, Row, Row]>([
    ['is still being edited', { updatedAt: new Date() }, {}],
    ['is up to date', {}, { stashOutdated: false }],
    ['may be live', {}, { publishState: 'unknown' }],
    ['waits for nobody', { subscriptionQueues: [{ status: 'completed' }] }, {}],
  ])('leaves a draft alone that %s', async (_name, fields, file) => {
    const draft = addDraft(fields, file);

    await refreshOutdatedStashItems();

    expect(draft.status).toBe('draft');
    expect(world.schedule).not.toHaveBeenCalled();
  });
});
