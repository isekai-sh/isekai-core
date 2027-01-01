import cron from 'node-cron';
import { NO_FILE_WAS_PUBLISHED } from '@isekai/shared';
import { prisma } from '../db/index.js';
import { scheduleDeviation } from '../queues/deviation-publisher.js';

/**
 * Sta.sh Refresh
 *
 * Uploads a draft to Sta.sh again after an edit, while it waits for its subscriber
 * submission. The browser cannot claim it until the new copy is there. The same Sta.sh item
 * is overwritten, so its link stays valid.
 */

/** Wait until the artist has stopped editing. */
const QUIET_MS = 2 * 60 * 1000;
const BATCH_SIZE = 50;

export async function refreshOutdatedStashItems(): Promise<void> {
  const isOutdated = {
    status: 'draft' as const,
    scheduledAt: null,
    executionLockId: null,
    stashItemId: { not: null },
    updatedAt: { lt: new Date(Date.now() - QUIET_MS) },
    subscriptionQueues: { some: { status: 'pending' as const } },
    AND: [NO_FILE_WAS_PUBLISHED, { files: { some: { stashOutdated: true } } }],
  };
  const drafts = await prisma.deviation.findMany({
    where: isOutdated,
    select: { id: true, userId: true, uploadMode: true },
    orderBy: { updatedAt: 'asc' },
    take: BATCH_SIZE,
  });

  for (const draft of drafts) {
    try {
      const now = new Date();
      const claimed = await prisma.deviation.updateMany({
        where: { id: draft.id, ...isOutdated },
        data: {
          status: 'scheduled',
          stashOnly: true,
          scheduledAt: now,
          actualPublishAt: now,
          jitterSeconds: 0,
          retryCount: 0,
          updatedAt: now,
        },
      });
      if (claimed.count === 0) continue;
      // If this fails, past-due recovery queues it
      await scheduleDeviation(draft.id, draft.userId, now, draft.uploadMode);
    } catch (error) {
      console.error(`[Sta.sh Refresh] Failed to queue draft ${draft.id}:`, error);
    }
  }
}

/** Runs every 2 minutes. */
export function startStashRefresh(): void {
  cron.schedule('*/2 * * * *', async () => {
    try {
      await refreshOutdatedStashItems();
    } catch (error) {
      console.error('[Sta.sh Refresh] Cron job failed:', error);
    }
  });
  console.log('[Sta.sh Refresh] Cron job started (runs every 2 minutes)');
}
