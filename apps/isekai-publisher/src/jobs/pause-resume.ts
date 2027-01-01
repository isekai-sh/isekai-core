import { endPause } from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import { logFailure } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import { scheduleDeviation } from '../queues/deviation-publisher.js';
import { runOnCron } from './background.js';

/**
 * Ends pauses whose end has come. Posts that are overdue by then get new times, so nothing goes
 * out at once. With two publishers, one of them ends it and the other finds nothing to do.
 */
export async function resumeDuePauses(): Promise<void> {
  const now = new Date();
  const over = await prisma.user.findMany({
    where: { postingPausedAt: { not: null }, postingPausedUntil: { lte: now } },
    select: { id: true },
  });
  for (const { id } of over) {
    try {
      const moved = await endPause(prisma, id, {
        now,
        timeZone: serverTimeZone(),
        onlyIfOver: true,
      });
      if (!moved) continue;
      console.log(`[Pause] Posting goes on for ${id}, ${moved.length} post(s) have a new time`);
      for (const post of moved) {
        try {
          await scheduleDeviation(post.id, post.userId, post.at, post.uploadMode);
        } catch (error) {
          // Past-due recovery queues it when its time has come
          logFailure(`[Pause] Could not queue post ${post.id}:`, error);
        }
      }
    } catch (error) {
      logFailure(`[Pause] Could not end the pause of ${id}:`, error);
    }
  }
}

/** Every minute, also while a long run keeps the auto-scheduler busy. */
export function startPauseResume(): void {
  runOnCron('Pause', '* * * * *', resumeDuePauses);
  console.log('[Pause] Cron job started (runs every minute)');
}
