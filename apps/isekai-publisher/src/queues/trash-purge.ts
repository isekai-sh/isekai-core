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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { Job, Queue, Worker } from 'bullmq';
import { logQueueError } from '@isekai/shared/redis';
import { prisma } from '../db/index.js';
import { deletePosts } from '@isekai/shared/storage';
import { StructuredLogger } from '../lib/structured-logger.js';
import { queueRedis } from '../lib/queue-redis.js';
import { counted } from '../lib/running-jobs.js';

export interface TrashPurgeJobData {
  deviationId: string;
  userId: string;
  discardedAt: string;
}

export const trashPurgeQueue = new Queue<TrashPurgeJobData>('trash-purge', {
  connection: queueRedis,
  defaultJobOptions: {
    attempts: 7,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail: { age: 30 * 24 * 3600, count: 1000 },
  },
});

export const trashPurgeWorker = new Worker<TrashPurgeJobData>(
  'trash-purge',
  counted(async (job: Job<TrashPurgeJobData>) => {
    const { deviationId, userId, discardedAt } = job.data;
    const discardToken = new Date(discardedAt);
    const now = new Date();
    const logger = StructuredLogger.createJobLogger(job);

    if (Number.isNaN(discardToken.getTime())) {
      throw new Error('Trash purge job has an invalid discardedAt token');
    }

    // All in one transaction: the artist either restores the post with its images, or it is
    // gone. The token protects a later trash cycle. A post claimed by an older version may
    // have lost some of its images already, so it is finished too.
    const { postIds, files } = await prisma.$transaction((tx) =>
      deletePosts(tx, {
        id: deviationId,
        userId,
        status: 'trashed',
        discardedAt: discardToken,
        OR: [{ purgeAfter: { lte: now } }, { purgeStartedAt: { not: null } }],
      })
    );
    if (postIds.length === 0) {
      logger.info('Skipping stale or restored trash purge job', { deviationId, userId });
      return { skipped: true, filesDeleted: 0 };
    }

    logger.info('Trash purge completed', { deviationId, filesDeleted: files });
    return { skipped: false, filesDeleted: files, deviationDeleted: true };
  }),
  { connection: queueRedis, concurrency: 2 }
);

export async function queueTrashPurge(data: TrashPurgeJobData): Promise<void> {
  const discardTime = new Date(data.discardedAt).getTime();
  if (Number.isNaN(discardTime)) throw new Error('Cannot enqueue trash purge without discardedAt');

  const jobId = `trash-purge-${data.deviationId}-${discardTime}`;
  const existing = await trashPurgeQueue.getJob(jobId);
  if (existing) {
    if ((await existing.getState()) === 'failed') await existing.retry();
    return;
  }

  await trashPurgeQueue.add('purge', data, { jobId });
}

trashPurgeQueue.on('error', logQueueError('Trash Purge'));
trashPurgeWorker.on('error', logQueueError('Trash Purge'));
trashPurgeWorker.on('failed', (job, error) => {
  if (job) StructuredLogger.createJobLogger(job).error('Trash purge job failed', error, job.data);
});
