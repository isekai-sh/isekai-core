import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const redis = vi.hoisted(() => ({ status: 'ready' }));
vi.mock('./queue-redis.js', () => ({ queueRedis: redis }));

import { counted, waitForWork } from './running-jobs.js';

const never = new Promise<void>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  redis.status = 'ready';
});
afterEach(() => vi.useRealTimers());

it('waits for the work', async () => {
  const waiting = waitForWork(new Promise((resolve) => setTimeout(resolve, 60_000)));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await waiting).toBe(true);
});

it('stops waiting without Redis, but only when no job runs', async () => {
  let finish = () => {};
  const job = counted(() => new Promise<void>((resolve) => (finish = resolve)))();
  redis.status = 'reconnecting';
  const settled = vi.fn();
  void waitForWork(never).then(settled);

  await vi.advanceTimersByTimeAsync(60_000);
  expect(settled).not.toHaveBeenCalled();

  finish();
  await job;
  await vi.advanceTimersByTimeAsync(4_000);
  expect(settled).toHaveBeenCalledWith(false);
});

it('goes on waiting when Redis comes back in time', async () => {
  redis.status = 'reconnecting';
  const settled = vi.fn();
  void waitForWork(never).then(settled);
  await vi.advanceTimersByTimeAsync(2_000);
  redis.status = 'ready';
  await vi.advanceTimersByTimeAsync(60_000);
  expect(settled).not.toHaveBeenCalled();
});
