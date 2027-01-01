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

import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const GENERATION_QUEUE_NAME = 'generation-dispatch';

export interface GenerationJobData {
  runId: string;
}

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const connection = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  lazyConnect: true,
  tls: redisUrl.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
});

export const generationQueue = new Queue<GenerationJobData>(GENERATION_QUEUE_NAME, {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: { age: 48 * 3600, count: 5000 },
    removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
  },
});

export async function queueGenerationRun(runId: string): Promise<void> {
  const jobId = `generation-${runId}`;
  const existing = await generationQueue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'waiting' || state === 'delayed' || state === 'active') return;
    await existing.remove();
  }

  await generationQueue.add('dispatch', { runId }, { jobId });
}

/** @returns false if the run has no job */
export async function cancelGenerationRun(runId: string): Promise<boolean> {
  const job = await generationQueue.getJob(`generation-${runId}`);
  if (!job) return false;
  await job.remove();
  return true;
}

export async function queueGenerationRunNonFatal(runId: string): Promise<void> {
  try {
    await Promise.race([
      queueGenerationRun(runId),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('generation enqueue timed out')), 1500)
      ),
    ]);
  } catch (error) {
    console.warn('[Generation] Run saved; dispatch will be recovered by the scheduler', {
      runId,
      error: error instanceof Error ? error.message : 'unknown error',
    });
  }
}
