import type { Redis } from 'ioredis';
import { expect, it, vi } from 'vitest';
import { countActiveJobs } from './active-jobs.js';

it('adds up the running jobs of all queues', async () => {
  const queues = [{ getActiveCount: async () => 2 }, { getActiveCount: async () => 1 }];
  expect(await countActiveJobs({ status: 'ready' } as Redis, queues)).toBe(3);
});

it('fails without Redis instead of waiting for it', async () => {
  const getActiveCount = vi.fn();
  const redis = { status: 'reconnecting' } as Redis;
  await expect(countActiveJobs(redis, [{ getActiveCount }])).rejects.toThrow('not connected');
  expect(getActiveCount).not.toHaveBeenCalled();
});
