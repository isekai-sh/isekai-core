import { createQueueRedis } from '@isekai/shared/redis';

/**
 * The connection of all queues and workers of this process, and of everything their jobs keep in
 * Redis. Each worker adds one of its own to wait for new jobs.
 */
export const queueRedis = createQueueRedis(
  'Publisher',
  process.env.REDIS_URL || 'redis://localhost:6379'
);
