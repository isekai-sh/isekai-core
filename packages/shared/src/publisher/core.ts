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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import type { Job } from 'bullmq';
import type { DeviationStatus } from '@prisma/client';
import { UnrecoverableError } from 'bullmq';
import type {
  PublisherDependencies,
  DeviationPublishJobData,
  PublishJobResult,
  DeviationWithRelations,
} from './types.js';
import {
  CHECKING_MESSAGE,
  filesToPublish,
  isFullyLive,
  mayBeLive,
  MAY_BE_LIVE_MESSAGE,
  MayBeLiveError,
} from './file-state.js';
import { notBeingPublished } from './execution-lock.js';
import { NOT_PAUSED } from './pause.js';
import { holdPost, letGoOfPost } from './held-posts.js';
import {
  interruptedMessage,
  markFailed,
  returnToDraft,
  stopAsMayBeLive,
  stopPublishing,
} from './post-state.js';
import { savePublished } from './save-published.js';

/**
 * The account is rate limited, so the post has to wait. The worker delays only this
 * job and the wait does not count as a try.
 */
export class PublishDeferredError extends Error {
  constructor(
    readonly waitMs: number,
    reason: string
  ) {
    super(`Publishing waits ${Math.round(waitMs)}ms: ${reason}`);
    this.name = 'PublishDeferredError';
  }
}

/** Every file is live, but the post could not be saved. Trying again sends nothing. */
class SaveError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'SaveError';
  }
}

const SAVE_FAILED_MESSAGE =
  'This post is live on DeviantArt, but saving that failed. Retry to finish it; nothing is sent again.';

/** How long to wait before looking for an unconfirmed post in the gallery again. */
const CHECK_INTERVAL_MS = 2 * 60 * 1000;

/** Clocks of two services differ a little, so a job that is this early is on time. */
const EARLY_MS = 1000;

/** In any other state the post was cancelled, trashed or finished, and its job is a leftover. */
const PUBLISHABLE_STATUSES: DeviationStatus[] = ['scheduled', 'publishing'];

/**
 * Acquire execution lock using optimistic locking
 *
 * Prevents concurrent execution of the same deviation publish job across multiple workers,
 * and publishing a post that is no longer meant to go out, not yet, or not while its account is
 * paused. A job can be left over from an earlier time of the post.
 * Uses updateMany with conditional WHERE clause to ensure atomic lock acquisition.
 *
 * @param deviationId - ID of the deviation to lock
 * @param lockId - Unique lock identifier (typically job.id + timestamp)
 * @param prisma - Prisma client instance
 * @returns true if lock acquired, false if already locked by another worker or not to be published now
 */
async function acquireExecutionLock(
  deviationId: string,
  lockId: string,
  prisma: any
): Promise<boolean> {
  try {
    // Use optimistic locking - increment version and set lock atomically
    const result = await prisma.deviation.updateMany({
      where: {
        id: deviationId,
        status: { in: PUBLISHABLE_STATUSES },
        user: NOT_PAUSED,
        AND: [
          notBeingPublished(),
          {
            OR: [
              { actualPublishAt: null },
              { actualPublishAt: { lte: new Date(Date.now() + EARLY_MS) } },
            ],
          },
        ],
      },
      data: {
        executionLockId: lockId,
        executionLockedAt: new Date(),
        executionVersion: { increment: 1 },
        updatedAt: new Date(),
      },
    });

    return result.count > 0;
  } catch (error) {
    console.error('[Lock] Failed to acquire execution lock:', error);
    return false;
  }
}

/**
 * Release execution lock
 *
 * Removes the lock held by this worker. Only releases if we own the lock (lockId matches).
 * Safe to call even if lock doesn't exist or is owned by another worker.
 *
 * @param deviationId - ID of the deviation to unlock
 * @param lockId - Lock identifier to verify ownership
 * @param prisma - Prisma client instance
 */
async function releaseExecutionLock(
  deviationId: string,
  lockId: string,
  prisma: any
): Promise<void> {
  try {
    await prisma.deviation.updateMany({
      where: {
        id: deviationId,
        executionLockId: lockId, // Only release if we own the lock
      },
      data: {
        executionLockId: null,
        executionLockedAt: null,
        updatedAt: new Date(),
      },
    });
  } catch (error) {
    console.error('[Lock] Failed to release execution lock:', error);
    // Non-fatal - stale lock cleanup will handle this
  }
}

/** End the job quietly. The post keeps its time and gets a new one when posting goes on. */
async function holdWhilePaused(
  deviationId: string,
  prisma: PublisherDependencies['prisma'],
  logger: any
): Promise<PublishJobResult> {
  logger.info('Posting is paused, so this post waits', { deviationId });
  await prisma.deviation.updateMany({
    where: { id: deviationId, status: 'publishing' },
    data: { status: 'scheduled', updatedAt: new Date() },
  });
  return { success: true, isPaused: true, results: [] };
}

/**
 * Result for a job that could not take the lock. None of these are errors, so all
 * report success and BullMQ does not retry them.
 */
async function resultWithoutLock(
  deviationId: string,
  prisma: PublisherDependencies['prisma'],
  logger: any
): Promise<PublishJobResult> {
  const current = await prisma.deviation.findFirst({
    where: { id: deviationId },
    select: {
      status: true,
      deviationId: true,
      deviationUrl: true,
      actualPublishAt: true,
      user: { select: { postingPausedAt: true } },
    },
  });

  if (current?.status === 'published') {
    logger.info('Deviation already published, skipping', {
      deviationId: current.deviationId,
      deviationUrl: current.deviationUrl,
    });
    return {
      success: true,
      alreadyPublished: true,
      results: [{ deviationId: current.deviationId, url: current.deviationUrl! }],
    };
  }

  if (!current || !PUBLISHABLE_STATUSES.includes(current.status)) {
    logger.warn('Deviation is no longer scheduled, skipping leftover job', {
      deviationId,
      status: current?.status ?? 'deleted',
    });
    return { success: true, noLongerScheduled: true, results: [] };
  }

  if (current.user.postingPausedAt) return holdWhilePaused(deviationId, prisma, logger);

  const waitMs = Number(current.actualPublishAt ?? 0) - Date.now();
  if (waitMs > EARLY_MS) throw new PublishDeferredError(waitMs, 'it has a later time now');

  logger.warn('Failed to acquire execution lock - job already running elsewhere', { deviationId });
  return { success: true, alreadyRunning: true, results: [] };
}

async function loadPost(
  prisma: PublisherDependencies['prisma'],
  { deviationId, userId }: DeviationPublishJobData
): Promise<DeviationWithRelations> {
  const deviation = (await prisma.deviation.findFirst({
    where: { id: deviationId },
    include: {
      files: true,
      user: true,
    },
  })) as DeviationWithRelations | null;

  if (!deviation) {
    throw new Error(`Deviation ${deviationId} not found`);
  }

  if (!deviation.user) {
    throw new Error(`User ${userId} not found`);
  }

  return deviation;
}

/** Keep the post scheduled and look for it in the gallery again in a while. */
async function checkAgainLater(
  deviationId: string,
  prisma: PublisherDependencies['prisma']
): Promise<never> {
  await prisma.deviation.update({
    where: { id: deviationId },
    data: { status: 'scheduled', errorMessage: CHECKING_MESSAGE, updatedAt: new Date() },
  });
  throw new PublishDeferredError(CHECK_INTERVAL_MS, 'DeviantArt did not confirm a file');
}

/**
 * Core deviation publishing job logic
 *
 * This function contains the shared publishing logic used by both
 * the backend service and the standalone publisher service.
 *
 * @param job - BullMQ job containing deviation publish data
 * @param deps - Dependencies injected by the calling service
 * @returns Result indicating success/failure and published deviation info
 */
export async function publishDeviationJob(
  job: Job<DeviationPublishJobData>,
  deps: PublisherDependencies
): Promise<PublishJobResult> {
  const { deviationId, userId, uploadMode } = job.data;
  const maxAttempts = job.opts.attempts || 7;
  const logger = deps.logger.createJobLogger(job);
  const startTime = Date.now();

  // STEP 0: Acquire execution lock (CRITICAL - prevents concurrent execution)
  const lockId = `${job.id}-${Date.now()}`;
  const lockAcquired = await acquireExecutionLock(deviationId, lockId, deps.prisma);

  if (!lockAcquired) {
    return resultWithoutLock(deviationId, deps.prisma, logger);
  }

  const heldPost = holdPost(job, deviationId, lockId);
  logger.info('Acquired execution lock', { lockId });

  try {
    logger.info('Starting deviation publish job', {
      uploadMode,
      maxAttempts,
      lockId,
    });

    // STEP 1: Rate Limit Check
    const rateLimitCheck = await deps.rateLimiter.shouldAllowRequest(userId);
    if (!rateLimitCheck.allowed) {
      logger.warn('Rate limit active, will retry', {
        waitMs: rateLimitCheck.waitMs,
        reason: rateLimitCheck.reason,
      });
      throw new PublishDeferredError(rateLimitCheck.waitMs, rateLimitCheck.reason);
    }

    // STEP 2: A file that may already be live is settled before anything else, also before
    // the limit of tries. This is the one way into publishing, for first tries, retries and
    // recovered posts alike.
    let deviation = await loadPost(deps.prisma, job.data);
    // The pause was saved in the moment the lock was taken
    if (deviation.user.postingPausedAt) {
      return await holdWhilePaused(deviationId, deps.prisma, logger);
    }
    if (mayBeLive(deviation.files)) {
      const outcome = await deps.reconcile(deviation, deviation.user);
      if (outcome === 'wait') return await checkAgainLater(deviationId, deps.prisma);
      if (outcome === 'ask') {
        await stopAsMayBeLive(deps.prisma, deviation);
        logger.warn('Post may already be live, waiting for the artist');
        throw new UnrecoverableError(MAY_BE_LIVE_MESSAGE);
      }
      deviation = await loadPost(deps.prisma, job.data);
    }

    deps.metricsCollector.recordJobStart(job.id!, deviationId);

    // STEP 3: Count this try before it starts. The count lives on the post, not on the
    // job, so a worker that dies and a job that recovery replaces still use one up.
    // Note: Status stays 'scheduled' until publish succeeds (atomic update after API call)
    const { retryCount: attemptNumber } = await deps.prisma.deviation.update({
      where: { id: deviationId },
      data: {
        retryCount: { increment: 1 },
        lastRetryAt: new Date(),
        updatedAt: new Date(),
      },
      select: { retryCount: true },
    });
    heldPost.isTryCounted = true;

    if (attemptNumber > maxAttempts && !isFullyLive(deviation.files, uploadMode)) {
      const message = interruptedMessage(maxAttempts);
      await stopPublishing(deps.prisma, deviation, message);
      logger.error(message);
      throw new UnrecoverableError(message);
    }

    if (!deviation.files || deviation.files.length === 0) {
      throw new Error(`Deviation ${deviationId} has no files`);
    }

    try {
      // STEP 4: Check for Sta.sh-only mode (only submit to Sta.sh, don't publish). A copy
      // that is out of date since an edit is uploaded again.
      const isStaged =
        deviation.stashItemId &&
        !filesToPublish(deviation.files, uploadMode).some((file) => file.stashOutdated);
      if (deviation.stashOnly && isStaged) {
        // Already submitted to Sta.sh. Keep the local record in Drafts while
        // the browser-side subscription workflow is pending.
        logger.info('Deviation already in Sta.sh (Sta.sh-only mode), skipping publish', {
          stashItemId: deviation.stashItemId,
        });

        await deps.prisma.deviation.update({
          where: { id: deviationId },
          data: {
            ...returnToDraft(null),
            stashedAt: deviation.stashedAt ?? new Date(),
            updatedAt: new Date(),
          },
        });

        // Post count tracking removed (open-source version)

        return {
          success: true,
          alreadyPublished: true,
          results: [{ deviationId: deviation.stashItemId, url: '' }],
        };
      }

      // STEP 5: Publish to DeviantArt (EXTERNAL API - cannot rollback)
      // Note: Status remains 'scheduled' until transaction completes after successful API call
      // For Sta.sh-only mode, this will only submit to Sta.sh and not publish
      logger.info(
        deviation.stashOnly ? 'Submitting to Sta.sh (Sta.sh-only mode)' : 'Publishing to DeviantArt'
      );
      const result = await deps.publishToDeviantArt(deviation, deviation.user, uploadMode, lockId);

      // Handle single result (single mode) or array of results (multiple mode)
      const results = Array.isArray(result) ? result : [result];

      // For simplicity, store the first deviation URL/ID
      // In multiple mode, each file creates a separate deviation on DeviantArt
      const primaryResult = results[0];

      // STEP 6: Save the post
      if (deviation.stashOnly) {
        // Sta.sh is intermediate storage. Keep the Core item as a draft (with Sta.sh
        // metadata) until the browser verifies tier submission.
        await deps.prisma.deviation.update({
          where: { id: deviationId },
          data: {
            ...returnToDraft(null),
            stashedAt: new Date(),
            publishedAt: null,
            stashItemId: primaryResult.deviationId, // The result contains stashItemId in deviationId field
            updatedAt: new Date(),
          },
        });
      } else {
        try {
          await savePublished(deps.prisma, deviation, primaryResult, logger);
        } catch (error) {
          throw new SaveError(error);
        }
      }

      // STEP 7: Queue storage cleanup (fire-and-forget, separate queue with retries)
      // Don't fail the job if storage cleanup queueing fails - the deviation is already published
      // Keep local originals for stashed items until subscriber submission has
      // been verified. They remain useful for reconciliation and recovery.
      if (!deviation.stashOnly) {
        try {
          await deps.queueStorageCleanup(deviationId, userId);
        } catch (cleanupError) {
          logger.warn(
            'Failed to queue storage cleanup - will not retry, files will remain in storage',
            {
              cleanupError: cleanupError instanceof Error ? cleanupError.message : 'Unknown error',
              deviationId,
            }
          );
        }
      }

      // The post is saved, so nothing after this may send it back to be tried again
      try {
        await deps.rateLimiter.recordSuccess(userId);
      } catch (error) {
        logger.warn('Failed to record the success in the rate limiter', {
          error: error instanceof Error ? error.message : String(error),
        });
      }

      const latencyMs = Date.now() - startTime;
      deps.metricsCollector.recordJobSuccess(job.id!, latencyMs);

      logger.info('Successfully published deviation', {
        deviationUrl: primaryResult.url,
        latencyMs,
        uploadMode,
      });

      return {
        success: true,
        results,
      };
    } catch (error: any) {
      // STEP 8: Enhanced Error Handling
      // After a long stall another worker may have taken the post over and finished it
      const held = await deps.prisma.deviation.updateMany({
        where: { id: deviationId, executionLockId: lockId },
        data: { executionLockedAt: new Date() },
      });
      if (held.count === 0) {
        logger.warn('Another worker took over this post, leaving it alone', {
          error: error instanceof Error ? error.message : String(error),
        });
        return { success: true, alreadyRunning: true, results: [] };
      }

      if (error instanceof MayBeLiveError) {
        logger.error('DeviantArt did not confirm a publish call', error.cause ?? error);
        return await checkAgainLater(deviationId, deps.prisma);
      }

      const isSaveError = error instanceof SaveError;
      const categorized = deps.errorCategorizer.categorize(isSaveError ? error.cause : error);
      const latencyMs = Date.now() - startTime;

      logger.error('Failed to publish deviation', error, {
        errorCategory: categorized.category,
        isRetryable: categorized.isRetryable,
        latencyMs,
        username: deviation.user?.username,
        deviationTitle: deviation.title,
        scheduledTime: deviation.scheduledAt?.toISOString(),
      });

      if (categorized.category === 'RATE_LIMIT' && !isSaveError) {
        const waitMs: number = await deps.rateLimiter.recordFailure(userId, error.retryAfter);
        deps.metricsCollector.recordRateLimitHit(userId, waitMs);
        heldPost.isTryCounted = false;
        await deps.prisma.deviation.update({
          where: { id: deviationId },
          data: {
            status: 'scheduled',
            retryCount: { decrement: 1 }, // Not the post's fault, so not one of its tries
            errorMessage: 'DeviantArt is limiting this account. Publishing continues by itself.',
            updatedAt: new Date(),
          },
        });
        throw new PublishDeferredError(waitMs, 'DeviantArt answered with a rate limit');
      }

      deps.metricsCollector.recordJobFailure(job.id!, categorized, latencyMs);

      const categoryMaxAttempts = categorized.retryStrategy?.maxAttempts ?? 0;
      const allowedAttempts = categorized.isRetryable
        ? Math.min(maxAttempts, Math.max(1, categoryMaxAttempts))
        : 1;
      const shouldRetry = isSaveError
        ? attemptNumber < maxAttempts
        : categorized.isRetryable && attemptNumber < allowedAttempts;
      const isAuthBlocked = !isSaveError && categorized.category === 'REFRESH_TOKEN_EXPIRED';

      if (!shouldRetry) {
        // Authentication failures are account-level. Preserve the scheduled
        // item so reconnecting can resume it instead of silently losing the
        // intended schedule. Other posts end as failed.
        if (isAuthBlocked) {
          await deps.prisma.deviation.update({
            where: { id: deviationId },
            data: {
              status: 'scheduled',
              retryCount: 0, // Reconnecting gives the post all its tries again
              errorMessage: 'Publishing is paused until this DeviantArt account is reconnected.',
              updatedAt: new Date(),
            },
          });
        } else if (isSaveError) {
          // Not a draft: it is live
          await deps.prisma.deviation.update({
            where: { id: deviationId },
            data: { ...markFailed(SAVE_FAILED_MESSAGE), updatedAt: new Date() },
          });
        } else {
          await stopPublishing(
            deps.prisma,
            deviation,
            error instanceof Error ? error.message : 'Unknown error'
          );
        }

        logger.error(
          isAuthBlocked
            ? 'Publishing blocked by account authorization; scheduled item preserved'
            : 'Job will not be retried; the post waits for the artist'
        );
      } else {
        // Reset to scheduled status for retry
        await deps.prisma.deviation.update({
          where: { id: deviationId },
          data: {
            status: 'scheduled',
            errorMessage: categorized.errorContext.message,
            updatedAt: new Date(),
          },
        });

        deps.metricsCollector.recordJobRetry(job.id!);
        logger.info('Job will retry', {
          nextAttempt: attemptNumber + 1,
          maxAttempts: allowedAttempts,
        });
      }

      if (!shouldRetry) {
        const terminalError = new UnrecoverableError(
          error instanceof Error ? error.message : 'Unrecoverable publishing failure'
        );
        (terminalError as any).code = error?.code;
        throw terminalError;
      }

      // The worker picks the wait from this, as the job's own count restarts when
      // recovery replaces the job.
      throw Object.assign(error, { publishAttempt: attemptNumber });
    }
  } finally {
    // ALWAYS release lock, even on error
    await releaseExecutionLock(deviationId, lockId, deps.prisma);
    letGoOfPost(heldPost);
    logger.info('Released execution lock', { lockId });
  }
}
