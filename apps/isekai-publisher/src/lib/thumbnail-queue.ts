import { Queue } from 'bullmq';
import { logQueueError } from '@isekai/shared/redis';
import {
  THUMBNAIL_QUEUE_NAME,
  THUMBNAIL_VERSION,
  type ThumbnailJobData,
} from '@isekai/shared/storage';
import { queueRedis } from './queue-redis.js';

export const thumbnailQueue = new Queue<ThumbnailJobData>(THUMBNAIL_QUEUE_NAME, {
  connection: queueRedis,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 24 * 3600, count: 5000 },
    removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
  },
});

thumbnailQueue.on('error', logQueueError('Thumbnails'));

export function thumbnailJobId(deviationFileId: string, version = THUMBNAIL_VERSION): string {
  return `thumbnail-${deviationFileId}-v${version}`;
}

export async function enqueueThumbnail(deviationFileId: string, targetVersion = THUMBNAIL_VERSION) {
  const jobId = thumbnailJobId(deviationFileId, targetVersion);
  const existing = await thumbnailQueue.getJob(jobId);
  // A finished job keeps its id, and BullMQ ignores an add with a known id. Drop it so the file
  // can run again, for example after a run that was skipped while another worker held its lease.
  if (existing && ['completed', 'failed'].includes(await existing.getState())) {
    await existing.remove();
  }
  await thumbnailQueue.add('generate-v1', { deviationFileId, targetVersion }, { jobId });
}
