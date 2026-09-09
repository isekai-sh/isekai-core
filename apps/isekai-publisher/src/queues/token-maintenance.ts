import { Queue, Worker, Job } from 'bullmq';
import { Redis } from 'ioredis';
import { prisma } from '../db/index.js';
import { refreshTokenIfNeeded } from '../lib/deviantart.js';
import {
  sendRefreshTokenWarningEmail,
  sendRefreshTokenExpiredEmail,
} from '../lib/email-service.js';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  tls: redisUrl.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
});

interface TokenMaintenanceJobData {
  type: 'active_account_guardian' | 'long_term_maintenance';
}

export const tokenMaintenanceQueue = new Queue<TokenMaintenanceJobData>('token-maintenance', {
  connection,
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

async function claimAndSendExpiredNotification(
  user: any,
  scheduledCount: number
): Promise<boolean> {
  const claim = await prisma.user.updateMany({
    where: { id: user.id, refreshTokenExpiredEmailSent: false },
    data: { refreshTokenExpiredEmailSent: true },
  });
  if (claim.count !== 1) return false;
  await sendRefreshTokenExpiredEmail(user, scheduledCount);
  return true;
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
      if (error.code === 'REFRESH_TOKEN_EXPIRED') {
        results.reauthRequired++;
        const scheduledCount = await prisma.deviation.count({
          where: { userId: user.id, status: 'scheduled' },
        });
        await claimAndSendExpiredNotification(user, scheduledCount);
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return results;
}

export const tokenMaintenanceWorker = new Worker<TokenMaintenanceJobData>(
  'token-maintenance',
  async (job: Job<TokenMaintenanceJobData>) => {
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
    const warnBefore = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
    const users = await prisma.user.findMany({
      where: {
        deviantArtAuthState: 'active',
        refreshTokenExpiresAt: { lte: maintainBefore },
      },
      orderBy: { id: 'asc' },
    });

    const results = await refreshAccounts(users);
    // Refresh responses rotate the refresh token and extend its estimated
    // expiry. Reload before deciding whether a warning is still warranted.
    const currentUsers = users.length
      ? await prisma.user.findMany({
          where: { id: { in: users.map((user) => user.id) } },
          orderBy: { id: 'asc' },
        })
      : [];
    for (const user of currentUsers) {
      if (
        user.refreshTokenExpiresAt <= warnBefore &&
        user.refreshTokenExpiresAt > now &&
        !user.refreshTokenWarningEmailSent
      ) {
        const scheduledCount = await prisma.deviation.count({
          where: { userId: user.id, status: 'scheduled' },
        });
        await sendRefreshTokenWarningEmail(
          user,
          Math.max(
            0,
            Math.floor((user.refreshTokenExpiresAt.getTime() - now.getTime()) / 86_400_000)
          ),
          scheduledCount
        );
        await prisma.user.updateMany({
          where: { id: user.id, refreshTokenWarningEmailSent: false },
          data: { refreshTokenWarningEmailSent: true },
        });
      }
    }
    console.log('[Token Maintenance] Long-term maintenance completed', results);
    return results;
  },
  { connection, concurrency: 1 }
);

tokenMaintenanceWorker.on('completed', (_job, result) => {
  console.log('[Token Maintenance] Job completed:', result);
});
tokenMaintenanceWorker.on('failed', (_job, error) => {
  console.error('[Token Maintenance] Job failed:', error.message);
});
tokenMaintenanceWorker.on('error', (error) => {
  console.error('[Token Maintenance] Worker error:', error.message);
});
