import cron from 'node-cron';
import { interruptedMessage, isFullyLive, mayBeLive, stopPublishing } from '@isekai/shared';
import { prisma, Deviation, DeviationFile, User } from '../db/index.js';
import { MAX_PUBLISH_ATTEMPTS, recoveryDelayMs } from '../lib/publish-retry.js';
import { deviationPublisherQueue, scheduleDeviation } from '../queues/deviation-publisher.js';

/**
 * Stuck Job Recovery System
 *
 * Recovers deviations stuck in intermediate states due to worker crashes.
 * Runs every 15 minutes to check for jobs stuck > 1 hour.
 *
 * Recovery scenarios:
 * 1. A job still waiting or running → Leave it alone, it will finish the post itself
 * 2. A file that is or may be live → Queue it, however often it was tried. The job settles
 *    what may be live before it sends anything, and only saves a post that is fully live.
 * 3. Interrupted before that → Reset and retry
 * 4. Retried too many times → Reset to draft
 */

const STUCK_TIMEOUT_MS = 60 * 60 * 1000; // 1 hour
const BATCH_SIZE = 100; // Process in batches to avoid overwhelming DB

/**
 * True if a job for this post will still run. Returning its post to draft would make
 * the publisher refuse that job.
 */
async function hasPendingJob(deviationId: string): Promise<boolean> {
  const job = await deviationPublisherQueue.getJob(`deviation-${deviationId}`);
  if (!job) return false;
  return !['completed', 'failed', 'unknown'].includes(await job.getState());
}

interface DeviationWithUser extends Deviation {
  user: User;
  files: DeviationFile[];
}

/**
 * Release stale locks before recovery
 *
 * Always release the lock before attempting recovery to prevent race conditions.
 * This ensures the job can be re-queued or processed without lock conflicts.
 */
async function releaseStaleLocksForRecovery(deviation: DeviationWithUser): Promise<void> {
  if (deviation.executionLockId) {
    console.log(`[Stuck Job Recovery] Releasing stale lock: ${deviation.executionLockId}`);
    await prisma.deviation.update({
      where: { id: deviation.id },
      data: {
        executionLockId: null,
        executionLockedAt: null,
        updatedAt: new Date(),
      },
    });
  }
}

/**
 * Main recovery function - finds and recovers stuck jobs
 */
async function recoverStuckJobs(): Promise<void> {
  const cutoffTime = new Date(Date.now() - STUCK_TIMEOUT_MS);

  try {
    const stuckDeviations = await prisma.deviation.findMany({
      where: {
        OR: [
          // Jobs with active lock but stuck > 1 hour. Only posts on their way out:
          // recovering a draft or a failed post would publish it unasked.
          {
            status: { in: ['scheduled', 'uploading', 'publishing'] },
            executionLockId: { not: null },
            executionLockedAt: { lt: cutoffTime },
          },
          // Legacy: Old statuses (backward compatibility during migration period)
          { status: 'uploading', updatedAt: { lt: cutoffTime } },
          { status: 'publishing', updatedAt: { lt: cutoffTime } },
        ],
      },
      include: { user: true, files: true },
      take: BATCH_SIZE,
      orderBy: [
        { executionLockedAt: 'asc' }, // Oldest locks first
        { updatedAt: 'asc' }, // Then by updatedAt for legacy cases
      ],
    });

    if (stuckDeviations.length === 0) {
      console.log('[Stuck Job Recovery] No stuck jobs found');
      return;
    }

    console.log(`[Stuck Job Recovery] Found ${stuckDeviations.length} stuck jobs, processing...`);

    let recovered = 0;
    let failed = 0;

    for (const deviation of stuckDeviations as DeviationWithUser[]) {
      try {
        // Check if user still exists (may have been deleted)
        const userExists = await prisma.user.findUnique({
          where: { id: deviation.userId },
          select: { id: true },
        });

        if (!userExists) {
          // User was deleted - clean up orphaned deviation
          console.log(
            `[Stuck Job Recovery] Skipping stuck job for deleted user: ${deviation.id} (userId: ${deviation.userId})`
          );

          // Delete orphaned deviation (files already queued for cleanup when user was deleted)
          await prisma.deviation.delete({
            where: { id: deviation.id },
          });
          console.log(`[Stuck Job Recovery] Deleted orphaned deviation: ${deviation.id}`);
          recovered++;
          continue;
        }

        if (await hasPendingJob(deviation.id)) {
          console.log(`[Stuck Job Recovery] Job still pending, skipping: ${deviation.id}`);
          continue;
        }

        // Always release stale lock before recovery
        await releaseStaleLocksForRecovery(deviation);

        // Cases 2 and 3
        const isSent =
          mayBeLive(deviation.files) || isFullyLive(deviation.files, deviation.uploadMode);
        if (isSent || deviation.retryCount < MAX_PUBLISH_ATTEMPTS) {
          await resetAndRetry(deviation);
          console.log(`[Stuck Job Recovery] Reset and queued retry: ${deviation.id}`);
          recovered++;
        }
        // Case 4: Retried too many times
        else {
          await resetToDraft(deviation);
          console.log(`[Stuck Job Recovery] Reset to draft: ${deviation.id}`);
          recovered++;
        }
      } catch (error) {
        console.error(`[Stuck Job Recovery] Failed to recover deviation ${deviation.id}:`, error);
        failed++;
      }
    }

    console.log(`[Stuck Job Recovery] Recovery complete: ${recovered} recovered, ${failed} failed`);

    // Alert if failure rate is high
    if (failed > 0 && failed / stuckDeviations.length > 0.1) {
      console.error(
        `[Stuck Job Recovery] WARNING: High failure rate ${failed}/${stuckDeviations.length} (${Math.round((failed / stuckDeviations.length) * 100)}%)`
      );
    }
  } catch (error) {
    console.error('[Stuck Job Recovery] Critical error in recovery process:', error);
  }
}

/**
 * Cases 2 and 3: Reset and retry an interrupted publish
 * The worker stopped before DeviantArt confirmed the post
 */
async function resetAndRetry(deviation: DeviationWithUser): Promise<void> {
  console.log(`[Stuck Job Recovery] Resetting stuck job for retry: ${deviation.id}`);

  const now = new Date();
  const reset = await prisma.deviation.updateMany({
    // Not if the artist cancelled it in the meantime
    where: { id: deviation.id, status: deviation.status },
    data: {
      status: 'scheduled',
      // Past-due recovery only sees posts with a publish time
      scheduledAt: deviation.scheduledAt ?? now,
      actualPublishAt: deviation.actualPublishAt ?? now,
      errorMessage: 'Job was stuck and has been automatically retried',
      updatedAt: now,
    },
  });
  if (reset.count === 0) return;

  const retryAt = new Date(now.getTime() + recoveryDelayMs(deviation.retryCount));
  await scheduleDeviation(deviation.id, deviation.userId, retryAt, deviation.uploadMode);

  console.log(`[Stuck Job Recovery] Retry queued for ${deviation.id}`);
}

/**
 * Case 4: Reset to draft
 * Retrying did not help
 */
async function resetToDraft(deviation: DeviationWithUser): Promise<void> {
  console.log(`[Stuck Job Recovery] Resetting to draft: ${deviation.id}`);

  await stopPublishing(prisma, deviation, interruptedMessage(deviation.retryCount));

  console.log(`[Stuck Job Recovery] Reset to draft: ${deviation.id}`);
}

/**
 * Start the cron job
 * Runs every 15 minutes
 */
export function startStuckJobRecovery(): void {
  // Run every 15 minutes
  cron.schedule('*/15 * * * *', async () => {
    try {
      await recoverStuckJobs();
    } catch (error) {
      console.error('[Stuck Job Recovery] Cron job failed:', error);
    }
  });

  console.log('[Stuck Job Recovery] Cron job started (runs every 15 minutes)');

  // Run once immediately on startup (helpful for catching issues after server restart)
  setTimeout(() => {
    console.log('[Stuck Job Recovery] Running initial recovery check...');
    recoverStuckJobs().catch((error) => {
      console.error('[Stuck Job Recovery] Initial recovery check failed:', error);
    });
  }, 5000); // 5 second delay to allow server to fully start
}
