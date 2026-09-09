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

// Custom backoff strategy that respects rate limit Retry-After headers
function calculateBackoff(attemptsMade: number, err: Error): number {
  const errorMessage = err?.message || '';

  // Check if this is a rate limit error with explicit wait time
  if (errorMessage.includes('RATE_LIMITED') || errorMessage.includes('RATE_LIMIT')) {
    // Extract wait time from error message (format: "Wait Xms")
    const match = errorMessage.match(/Wait (\d+)ms/);
    if (match) {
      const waitMs = parseInt(match[1]);
      console.log(
        `[Backoff] Rate limited - respecting Retry-After: ${waitMs}ms (${Math.round(
          waitMs / 1000
        )}s)`
      );
      return waitMs;
    }
  }

  // Check for circuit breaker open
  if (errorMessage.includes('CIRCUIT_OPEN')) {
    // Wait 30 seconds for circuit breaker to potentially close
    const waitMs = 30000;
    console.log(`[Backoff] Circuit breaker open - waiting ${waitMs}ms`);
    return waitMs;
  }

  // Default exponential backoff for other errors
  // 2s, 4s, 8s, 16s, 32s, 64s (max)
  const exponentialDelay = Math.min(2000 * Math.pow(2, attemptsMade), 64000);
  console.log(
    `[Backoff] Using exponential backoff: ${exponentialDelay}ms (attempt ${attemptsMade + 1})`
  );
  return exponentialDelay;
}

// Queue for scheduling deviations
export const deviationPublisherQueue = new Queue<DeviationPublishJobData>('deviation-publisher', {
  connection,
  defaultJobOptions: {
    attempts: parseInt(process.env.PUBLISHER_MAX_ATTEMPTS || '7'),
    backoff: calculateBackoff as any, // BullMQ accepts function for custom backoff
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

// Helper function to schedule a deviation with jitter
export async function scheduleDeviation(
  deviationId: string,
  userId: string,
  actualPublishAt: Date,
  uploadMode: UploadMode
) {
  const jobId = `deviation-${deviationId}`;

  // Check if job already exists (de-duplication)
  const existingJob = await deviationPublisherQueue.getJob(jobId);
  if (existingJob) {
    const state = await existingJob.getState();
    if (state === 'waiting' || state === 'delayed' || state === 'active') {
      console.log(
        `[Deviation Publisher] Job ${jobId} already exists with state ${state}, skipping`
      );
      return;
    }
    // Remove if completed/failed to allow re-queueing
    await existingJob.remove();
  }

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

  // Check if job already exists (de-duplication)
  const existingJob = await deviationPublisherQueue.getJob(jobId);
  if (existingJob) {
    const state = await existingJob.getState();
    if (state === 'waiting' || state === 'delayed' || state === 'active') {
      console.log(
        `[Deviation Publisher] Job ${jobId} already exists with state ${state}, skipping`
      );
      return;
    }
    // Remove if completed/failed to allow re-queueing
    await existingJob.remove();
  }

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
