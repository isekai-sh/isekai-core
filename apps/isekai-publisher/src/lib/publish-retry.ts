import type { Job } from 'bullmq';
import { DelayedError } from 'bullmq';
import { ErrorCategorizer, OUTAGE_BACKOFF_MS } from './error-categorizer.js';

/** Tries a post gets before publishing stops, whatever made them fail. */
export const MAX_PUBLISH_ATTEMPTS = parseInt(process.env.PUBLISHER_MAX_ATTEMPTS || '7');

const MAX_SPREAD_MS = 60_000;

/**
 * BullMQ backoff strategy: how long a failed try waits for the next one.
 *
 * BullMQ keeps job options as JSON, so a function in them is lost without an error.
 * Jobs carry `{ type: 'custom' }` and the worker holds this function.
 */
export function publishBackoff(attemptsMade: number, _type?: string, error?: Error): number {
  const attempt = (error as { publishAttempt?: number })?.publishAttempt ?? attemptsMade;
  const categorized = ErrorCategorizer.categorize(error ?? new Error('Unknown error'));
  return ErrorCategorizer.addJitter(ErrorCategorizer.getBackoffDelay(categorized, attempt - 1));
}

/** How long a recovered post waits, so that recovery does not cut its backoff short. */
export function recoveryDelayMs(tries: number): number {
  const index = Math.min(Math.max(tries, 1), OUTAGE_BACKOFF_MS.length) - 1;
  return OUTAGE_BACKOFF_MS[index];
}

/**
 * Put a rate-limited job back in the delayed set. This uses no attempt and holds up no
 * other job, unlike `worker.rateLimit`, which pauses the whole queue.
 *
 * Posts of one account wake up together and only one may go, so each deferral spreads
 * them further. Otherwise their wake-ups use up the start limit all accounts share.
 */
export async function deferJob(job: Job, waitMs: number, token?: string): Promise<never> {
  const deferrals = Math.max(0, (job.attemptsStarted ?? 1) - job.attemptsMade - 1);
  const spreadMs = Math.random() * Math.min(MAX_SPREAD_MS, 1000 * 2 ** deferrals);
  await job.moveToDelayed(Math.ceil(Date.now() + Math.max(1000, waitMs) + spreadMs), token);
  throw new DelayedError();
}
