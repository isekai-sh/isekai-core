import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

/**
 * Jobs of these queues that are running right now, in all processes.
 *
 * @throws if Redis is down. The queue itself would wait for it.
 */
export async function countActiveJobs(
  redis: Redis,
  queues: Pick<Queue, 'getActiveCount'>[]
): Promise<number> {
  if (redis.status !== 'ready') throw new Error('Redis is not connected');
  const counts = await Promise.all(queues.map((queue) => queue.getActiveCount()));
  return counts.reduce((total, count) => total + count, 0);
}
