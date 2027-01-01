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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queueAdd: vi.fn(),
  queueGetJob: vi.fn(),
  workerOn: vi.fn(),
  deletePosts: vi.fn(),
  loggerInfo: vi.fn(),
  loggerError: vi.fn(),
  loggerDebug: vi.fn(),
  processor: undefined as unknown as (job: any) => Promise<any>,
}));

vi.hoisted(() => {
  process.env.REDIS_URL = 'redis://localhost:6379';
});

vi.mock('bullmq', () => ({
  Queue: class {
    on = vi.fn();
    add = mocks.queueAdd;
    getJob = mocks.queueGetJob;
  },
  Worker: class {
    constructor(_name: string, handler: (job: any) => Promise<any>) {
      mocks.processor = handler;
    }
    on = mocks.workerOn;
  },
}));

vi.mock('ioredis', async () => {
  const RedisMock = (await import('ioredis-mock')).default;
  return { Redis: RedisMock };
});

vi.mock('@isekai/shared/storage', () => ({ deletePosts: mocks.deletePosts }));

vi.mock('../db/index.js', () => ({
  prisma: { $transaction: (work: any) => work('transaction') },
}));

vi.mock('../lib/structured-logger.js', () => ({
  StructuredLogger: {
    createJobLogger: () => ({
      info: mocks.loggerInfo,
      error: mocks.loggerError,
      debug: mocks.loggerDebug,
    }),
  },
}));

import { queueTrashPurge } from './trash-purge.js';

const discardedAt = '2026-09-01T00:00:00.000Z';
const job = { data: { deviationId: 'dev-1', userId: 'user-1', discardedAt } };
describe('trash purge queue', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queueGetJob.mockResolvedValue(null);
  });

  it('removes the post if it is still in this trash cycle and its time is over', async () => {
    mocks.deletePosts.mockResolvedValue({ postIds: ['dev-1'], files: 2 });

    await expect(mocks.processor(job)).resolves.toEqual({
      skipped: false,
      filesDeleted: 2,
      deviationDeleted: true,
    });

    expect(mocks.deletePosts).toHaveBeenCalledWith('transaction', {
      id: 'dev-1',
      userId: 'user-1',
      status: 'trashed',
      discardedAt: new Date(discardedAt),
      OR: [{ purgeAfter: { lte: expect.any(Date) } }, { purgeStartedAt: { not: null } }],
    });
  });

  it('skips a stale job when the draft was restored', async () => {
    mocks.deletePosts.mockResolvedValue({ postIds: [], files: 0 });
    await expect(mocks.processor(job)).resolves.toEqual({ skipped: true, filesDeleted: 0 });
  });

  it('refuses a job without a valid discard time', async () => {
    await expect(mocks.processor({ data: { ...job.data, discardedAt: 'never' } })).rejects.toThrow(
      'invalid discardedAt'
    );
    expect(mocks.deletePosts).not.toHaveBeenCalled();
  });

  it('retries an existing failed idempotent job instead of adding a duplicate', async () => {
    const retry = vi.fn();
    mocks.queueGetJob.mockResolvedValue({ getState: vi.fn().mockResolvedValue('failed'), retry });

    await queueTrashPurge(job.data);

    expect(retry).toHaveBeenCalledOnce();
    expect(mocks.queueAdd).not.toHaveBeenCalled();
  });

  it('uses the discard cycle in a stable unique job ID', async () => {
    await queueTrashPurge(job.data);

    expect(mocks.queueAdd).toHaveBeenCalledWith('purge', job.data, {
      jobId: `trash-purge-dev-1-${new Date(discardedAt).getTime()}`,
    });
  });
});
