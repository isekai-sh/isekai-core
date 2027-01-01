import { Queue, Worker, Job } from 'bullmq';
import { logQueueError } from '@isekai/shared/redis';
import { reportDatabaseOutage } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import { refreshTokenIfNeeded } from '../lib/deviantart.js';
import { queueRedis } from '../lib/queue-redis.js';
import { counted } from '../lib/running-jobs.js';

interface TokenMaintenanceJobData {
  type: 'active_account_guardian' | 'long_term_maintenance';
}

export const tokenMaintenanceQueue = new Queue<TokenMaintenanceJobData>('token-maintenance', {
  connection: queueRedis,
});

export async function scheduleTokenMaintenance() {
  const repeatableJobs = await tokenMaintenanceQueue.getRepeatableJobs();
  for (const job of repeatableJobs) {
    await tokenMaintenanceQueue.removeRepeatableByKey(job.key);
  }

  await tokenMaintenanceQueue.add(
    'active-account-guardian',
    { type: 'active_account_guardian' },
    { repeat: { pattern: '*/10 * * * *' }, jobId: 'token-guardian-active' }
  );
  await tokenMaintenanceQueue.add(
    'long-term-token-maintenance',
    { type: 'long_term_maintenance' },
    { repeat: { pattern: '17 2 * * *' }, jobId: 'token-maintenance-daily' }
  );
  console.log('[Token Maintenance] Scheduled active guardian (10m) and daily maintenance');
}

async function refreshAccounts(users: any[]) {
  const results = { checked: users.length, refreshed: 0, failed: 0, reauthRequired: 0 };
  for (const user of users) {
    try {
      await refreshTokenIfNeeded(user);
      results.refreshed++;
    } catch (error: any) {
      results.failed++;
      console.error('[Token Maintenance] Account refresh failed', {
        userId: user.id,
        code: error.code || 'unknown',
        message: error.message,
      });
      if (error.code === 'REFRESH_TOKEN_EXPIRED') results.reauthRequired++;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return results;
}

export const tokenMaintenanceWorker = new Worker<TokenMaintenanceJobData>(
  'token-maintenance',
  counted(async (job: Job<TokenMaintenanceJobData>) => {
    const now = new Date();

    if (job.data.type === 'active_account_guardian') {
      const refreshBefore = new Date(now.getTime() + 10 * 60 * 1000);
      const users = await prisma.user.findMany({
        where: {
          deviantArtAuthState: 'active',
          tokenExpiresAt: { lte: refreshBefore },
          OR: [
            { automations: { some: { enabled: true } } },
            { deviations: { some: { status: 'scheduled' } } },
          ],
        },
        orderBy: { id: 'asc' },
      });
      const results = await refreshAccounts(users);
      console.log('[Token Maintenance] Active guardian completed', results);
      return results;
    }

    const maintainBefore = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);
    const users = await prisma.user.findMany({
      where: {
        deviantArtAuthState: 'active',
        refreshTokenExpiresAt: { lte: maintainBefore },
      },
      orderBy: { id: 'asc' },
    });

    const results = await refreshAccounts(users);
    console.log('[Token Maintenance] Long-term maintenance completed', results);
    return results;
  }),
  { connection: queueRedis, concurrency: 1 }
);

tokenMaintenanceQueue.on('error', logQueueError('Token Maintenance'));
tokenMaintenanceWorker.on('error', logQueueError('Token Maintenance'));
tokenMaintenanceWorker.on('completed', (_job, result) => {
  console.log('[Token Maintenance] Job completed:', result);
});
tokenMaintenanceWorker.on('failed', (_job, error) => {
  if (!reportDatabaseOutage(error)) {
    console.error('[Token Maintenance] Job failed:', error.message);
  }
});
