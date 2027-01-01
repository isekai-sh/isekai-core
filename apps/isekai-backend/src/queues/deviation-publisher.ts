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

import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { UploadMode } from '@isekai/shared';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  tls: redisUrl.startsWith('rediss://')
    ? {
        rejectUnauthorized: false, // Accept self-signed certificates for internal Redis
      }
    : undefined,
});

export interface DeviationPublishJobData {
  deviationId: string;
  userId: string;
  uploadMode: UploadMode;
}

// Queue for scheduling deviations
export const deviationPublisherQueue = new Queue<DeviationPublishJobData>('deviation-publisher', {
  connection,
  defaultJobOptions: {
    attempts: parseInt(process.env.PUBLISHER_MAX_ATTEMPTS || '7'),
    backoff: { type: 'custom' }, // The publisher's worker decides the delays
    removeOnComplete: {
      age: 48 * 3600, // Keep completed jobs for 48 hours
      count: 5000,
    },
    removeOnFail: {
      age: 7 * 24 * 3600, // Keep failed jobs for 7 days
      count: 1000, // Prevent Redis memory exhaustion
    },
  },
});

/**
 * Remove the post's previous job. A job still waiting from an earlier schedule must
 * not be kept, because it would publish at the old time.
 *
 * @returns false if that job is running now, so no new one may be added
 */
async function clearPreviousJob(jobId: string): Promise<boolean> {
  const existingJob = await deviationPublisherQueue.getJob(jobId);
  if (!existingJob) return true;

  if ((await existingJob.getState()) === 'active') {
    console.log(`[Deviation Publisher] Job ${jobId} is already running, skipping`);
    return false;
  }

  await existingJob.remove();
  return true;
}

// Helper function to schedule a deviation with jitter
export async function scheduleDeviation(
  deviationId: string,
  userId: string,
  actualPublishAt: Date,
  uploadMode: UploadMode
) {
  const jobId = `deviation-${deviationId}`;

  if (!(await clearPreviousJob(jobId))) return;

  const delay = actualPublishAt.getTime() - Date.now();

  await deviationPublisherQueue.add(
    'publish-deviation',
    { deviationId, userId, uploadMode },
    {
      delay: Math.max(0, delay),
      jobId, // Use deviation ID as job ID for easy cancellation and de-duplication
    }
  );

  console.log(
    `[Deviation Publisher] Scheduled deviation ${deviationId} for ${actualPublishAt.toISOString()} (${uploadMode} mode)`
  );
}

// Helper function to publish immediately
export async function publishDeviationNow(
  deviationId: string,
  userId: string,
  uploadMode: UploadMode
) {
  const jobId = `deviation-${deviationId}`;

  if (!(await clearPreviousJob(jobId))) return;

  await deviationPublisherQueue.add(
    'publish-deviation',
    { deviationId, userId, uploadMode },
    {
      jobId, // Use deviation ID as job ID for de-duplication
    }
  );

  console.log(
    `[Deviation Publisher] Queued deviation ${deviationId} for immediate publishing (${uploadMode} mode)`
  );
}

// Helper function to cancel a scheduled deviation
export async function cancelScheduledDeviation(deviationId: string) {
  const jobId = `deviation-${deviationId}`;
  const job = await deviationPublisherQueue.getJob(jobId);

  if (job) {
    await job.remove();
    console.log(`[Deviation Publisher] Cancelled scheduled deviation ${deviationId}`);
    return true;
  }

  console.log(`[Deviation Publisher] No scheduled job found for deviation ${deviationId}`);
  return false;
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('[Deviation Publisher] Closing backend queue producer...');
  await deviationPublisherQueue.close();
  await connection.quit();
});
