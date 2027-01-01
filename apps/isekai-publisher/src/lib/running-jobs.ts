import { queueRedis } from './queue-redis.js';

let running = 0;

/** Wrap a job processor so that a stop can tell whether a job still runs. */
export function counted<Args extends unknown[], Result>(
  process: (...args: Args) => Promise<Result>
) {
  return async (...args: Args): Promise<Result> => {
    running++;
    try {
      return await process(...args);
    } finally {
      running--;
    }
  };
}

const POLL_MS = 250;
const REDIS_WAIT_MS = 3_000;

/**
 * Wait for everything that still runs, unless Redis is gone and no job is running. What is left
 * then, such as a worker asking for its next job, only waits for Redis and would use up the
 * whole limit of the stop.
 *
 * @returns false if it did not finish. The queues and workers cannot be closed then.
 */
export async function waitForWork(work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  let idleSince: number | undefined;
  const redisIsGone = new Promise<false>((resolve) => {
    timer = setInterval(() => {
      const isStuck = queueRedis.status !== 'ready' && running === 0;
      if (!isStuck) idleSince = undefined;
      else if (Date.now() - (idleSince ??= Date.now()) >= REDIS_WAIT_MS) resolve(false);
    }, POLL_MS);
  });
  try {
    return await Promise.race([work.then(() => true), redisIsGone]);
  } finally {
    clearInterval(timer);
  }
}
