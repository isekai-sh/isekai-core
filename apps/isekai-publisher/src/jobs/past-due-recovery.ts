import cron from 'node-cron';
import { interruptedMessage, isFullyLive, mayBeLive, stopPublishing } from '@isekai/shared';
import { prisma, type Deviation, type DeviationFile } from '../db/index.js';
import { MAX_PUBLISH_ATTEMPTS, recoveryDelayMs } from '../lib/publish-retry.js';
import { deviationPublisherQueue, scheduleDeviation } from '../queues/deviation-publisher.js';

/**
 * Past Due Recovery System
 *
 * Recovers deviations still 'scheduled' or 'publishing' past their publish time.
 * This happens when:
 * - BullMQ job queueing fails (Redis timeout, network error)
 * - Worker crashes before job is processed
 * - Jobs are lost from queue for any reason
 *
 * Runs every 10 minutes to check for items past their actualPublishAt time. Publish
 * now sets that time to now, so an interrupted one is found here too.
 *
 * A job that will still run is left alone: it may be waiting out a retry delay or a long
 * Retry-After. A recovered post keeps its count of tries and ends once they are used up,
 * so a post that kills the worker every time does not loop.
 *
 * Recovery never publishes. The job it queues first settles files that may already be live,
 * so those posts are queued even without tries left.
 */

const PAST_DUE_GRACE_PERIOD_MS = 2 * 60 * 1000; // 2 minutes grace period

/**
 * Main recovery function - finds and re-queues past due scheduled deviations
 */
async function recoverPastDueDeviations(): Promise<void> {
  const cutoffTime = new Date(Date.now() - PAST_DUE_GRACE_PERIOD_MS);

  try {
    // Find deviations that should have been published but are not
    const pastDueDeviations = await prisma.deviation.findMany({
      where: {
        status: { in: ['scheduled', 'publishing'] },
        actualPublishAt: { lt: cutoffTime },
        // Accounts waiting for a reconnect would fail at once and fill the batch,
        // hiding everyone else's posts. Reconnecting queues their posts again.
        user: { deviantArtAuthState: 'active' },
        // Don't recover actively locked jobs (avoid interfering with running workers)
        OR: [
          { executionLockId: null },
          { executionLockedAt: { lt: new Date(Date.now() - 10 * 60 * 1000) } }, // 10-min stale
        ],
      },
      // No limit: many posts waiting for a retry would hide the lost ones behind them
      select: {
        id: true,
        userId: true,
        uploadMode: true,
        stashOnly: true,
        retryCount: true,
        files: { select: { id: true, sortOrder: true, createdAt: true, publishState: true } },
      },
      orderBy: { actualPublishAt: 'asc' }, // Oldest first
    });

    if (pastDueDeviations.length === 0) {
      console.log('[Past Due Recovery] No past due deviations found');
      return;
    }

    console.log(
      `[Past Due Recovery] Found ${pastDueDeviations.length} past due deviations, checking queue status...`
    );

    let recovered = 0;
    let alreadyQueued = 0;
    let failed = 0;

    for (const deviation of pastDueDeviations) {
      try {
        // Check if job already exists in queue
        const jobId = `deviation-${deviation.id}`;
        const existingJob = await deviationPublisherQueue.getJob(jobId);

        if (existingJob) {
          const jobState = await existingJob.getState();

          if (jobState === 'completed' || jobState === 'failed') {
            // Job completed/failed but DB not updated - this is a stuck state
            // Remove the old job and re-queue
            await existingJob.remove();
            await reQueueDeviation(deviation);
            recovered++;
            console.log(
              `[Past Due Recovery] Recovered deviation ${deviation.id} (old job state: ${jobState})`
            );
          } else {
            alreadyQueued++;
            console.log(
              `[Past Due Recovery] Deviation ${deviation.id} already in queue (state: ${jobState}), skipping`
            );
          }
        } else {
          // No job found - this is the main recovery case
          await reQueueDeviation(deviation);
          recovered++;
          console.log(`[Past Due Recovery] Recovered deviation ${deviation.id} (no job found)`);
        }
      } catch (error) {
        console.error(`[Past Due Recovery] Failed to recover deviation ${deviation.id}:`, error);
        failed++;

        // Update deviation with error message
        try {
          await prisma.deviation.update({
            where: { id: deviation.id },
            data: {
              errorMessage: `Recovery failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
              updatedAt: new Date(),
            },
          });
        } catch (updateError) {
          console.error(
            `[Past Due Recovery] Failed to update error message for ${deviation.id}:`,
            updateError
          );
        }
      }
    }

    console.log(
      `[Past Due Recovery] Recovery complete: ${recovered} recovered, ${alreadyQueued} already queued, ${failed} failed`
    );

    // Alert if recovery rate is high (indicates systemic issues)
    if (recovered > 10) {
      console.error(
        `[Past Due Recovery] WARNING: High recovery rate ${recovered}/${pastDueDeviations.length} (${Math.round((recovered / pastDueDeviations.length) * 100)}%) - indicates systemic issues`
      );
    }

    // Alert if failure rate is high
    if (failed > 0 && failed / pastDueDeviations.length > 0.1) {
      console.error(
        `[Past Due Recovery] WARNING: High failure rate ${failed}/${pastDueDeviations.length} (${Math.round((failed / pastDueDeviations.length) * 100)}%)`
      );
    }
  } catch (error) {
    console.error('[Past Due Recovery] Critical error in recovery process:', error);
  }
}

type PastDueDeviation = Pick<
  Deviation,
  'id' | 'userId' | 'uploadMode' | 'stashOnly' | 'retryCount'
> & { files: Pick<DeviationFile, 'id' | 'sortOrder' | 'createdAt' | 'publishState'>[] };

/**
 * Queue a deviation again, or end it if it has used up its tries
 */
async function reQueueDeviation(deviation: PastDueDeviation): Promise<void> {
  const isSent = mayBeLive(deviation.files) || isFullyLive(deviation.files, deviation.uploadMode);
  if (deviation.retryCount >= MAX_PUBLISH_ATTEMPTS && !isSent) {
    await stopPublishing(prisma, deviation, interruptedMessage(deviation.retryCount));
    return;
  }

  await prisma.deviation.update({
    where: { id: deviation.id },
    data: {
      errorMessage: 'Scheduled job was lost and has been automatically recovered',
      updatedAt: new Date(),
    },
  });

  const retryAt = new Date(Date.now() + recoveryDelayMs(deviation.retryCount));
  await scheduleDeviation(deviation.id, deviation.userId, retryAt, deviation.uploadMode);
}

/**
 * Start the cron job
 * Runs every 10 minutes
 */
export function startPastDueRecovery(): void {
  // Run every 10 minutes
  cron.schedule('*/10 * * * *', async () => {
    try {
      await recoverPastDueDeviations();
    } catch (error) {
      console.error('[Past Due Recovery] Cron job failed:', error);
    }
  });

  console.log('[Past Due Recovery] Cron job started (runs every 10 minutes)');

  // Run once immediately on startup (helpful for catching issues after server restart)
  setTimeout(() => {
    console.log('[Past Due Recovery] Running initial recovery check...');
    recoverPastDueDeviations().catch((error) => {
      console.error('[Past Due Recovery] Initial recovery check failed:', error);
    });
  }, 10000); // 10 second delay to allow server to fully start
}

/**
 * Manually run recovery (for testing or manual intervention)
 */
export async function runPastDueRecovery(): Promise<void> {
  await recoverPastDueDeviations();
}
