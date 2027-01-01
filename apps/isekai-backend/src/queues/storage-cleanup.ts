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

const redisUrl = process.env.REDIS_URL!;

const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  tls: redisUrl.startsWith('rediss://')
    ? {
        rejectUnauthorized: false, // Accept self-signed certificates for internal Redis
      }
    : undefined,
});

export interface StorageCleanupJobData {
  deviationId: string;
  userId: string;
}

/**
 * Queue for cleaning up storage files after successful publish. The publisher runs the jobs.
 */
export const storageCleanupQueue = new Queue<StorageCleanupJobData>('storage-cleanup', {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 5000, // Start with 5 seconds
    },
    removeOnComplete: {
      age: 24 * 3600, // Keep completed jobs for 24 hours
      count: 1000,
    },
    removeOnFail: {
      age: 7 * 24 * 3600, // Keep failed jobs for 7 days for debugging
      count: 1000, // Prevent Redis memory exhaustion
    },
  },
});

/**
 * Queue storage cleanup job for a published deviation
 * Uses jobId to prevent duplicate cleanup jobs for the same deviation
 */
export async function queueStorageCleanup(deviationId: string, userId: string): Promise<void> {
  await storageCleanupQueue.add(
    'cleanup',
    { deviationId, userId },
    {
      jobId: `storage-cleanup-${deviationId}`, // Prevent duplicates
    }
  );
}
