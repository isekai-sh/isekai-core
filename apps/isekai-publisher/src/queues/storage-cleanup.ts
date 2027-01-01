import { Queue, Worker, Job } from 'bullmq';
import { logQueueError } from '@isekai/shared/redis';
import { filesInOrder } from '@isekai/shared';
import { prisma, type DeviationFileVariant } from '../db/index.js';
import { deleteFiles, lockPosts } from '@isekai/shared/storage';
import { StructuredLogger } from '../lib/structured-logger.js';
import { queueRedis } from '../lib/queue-redis.js';
import { counted } from '../lib/running-jobs.js';

export interface StorageCleanupJobData {
  deviationId: string;
  userId: string;
}

/**
 * Queue for cleaning up storage files after successful publish
 * Separate from main publisher queue to allow independent retries
 */
export const storageCleanupQueue = new Queue<StorageCleanupJobData>('storage-cleanup', {
  connection: queueRedis,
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

const PICTURE_WIDTH = 400;

/** The thumbnail that lists show from now on: the largest one up to 400 px. */
function pictureToKeep({ variants }: { variants: DeviationFileVariant[] }): string | null {
  const [best] = variants
    .filter((variant) => variant.width <= PICTURE_WIDTH)
    .sort((a, b) => b.width - a.width);
  return best?.storageKey ?? null;
}

/**
 * Worker to process storage cleanup jobs
 * Removes the records of published files and has their objects deleted. One small picture stays,
 * so that people still see what went out.
 */
export const storageCleanupWorker = new Worker<StorageCleanupJobData>(
  'storage-cleanup',
  counted(async (job: Job<StorageCleanupJobData>) => {
    const { deviationId, userId } = job.data;
    const attemptNumber = job.attemptsMade + 1;
    const logger = StructuredLogger.createJobLogger(job);

    logger.info('Starting storage cleanup job', {
      deviationId,
      userId,
      attemptNumber,
    });

    // Only files that are confirmed live. Without its original, a file that did not go out
    // could not be published again.
    const files = await prisma.$transaction(async (tx) => {
      await lockPosts(tx, [deviationId]);
      const post = await tx.deviation.findUnique({
        where: { id: deviationId },
        include: { files: { include: { variants: true } } },
      });
      if (!post) return [];
      const published = post.files.filter((file) => file.publishState === 'published');

      // Kept by an earlier run, if the files of this post went out at different times
      let picture = post.thumbnailKey;
      const [first] = filesInOrder(published);
      if (!picture && first) {
        picture = pictureToKeep(first);
        const isStillMade = ['pending', 'processing'].includes(first.thumbnailStatus);
        if (!picture && isStillMade && attemptNumber < (job.opts.attempts ?? 1)) {
          throw new Error('The thumbnail of this post is still being made, so the files stay');
        }
        if (picture) {
          await tx.deviation.update({
            where: { id: deviationId },
            data: { thumbnailKey: picture },
          });
        }
      }
      await deleteFiles(
        tx,
        published.map((file) => file.id),
        picture ?? undefined
      );
      return published;
    });

    const bytesFreed = files.reduce(
      (sum, file) =>
        sum + file.fileSize + file.variants.reduce((total, variant) => total + variant.fileSize, 0),
      0
    );
    logger.info('Storage cleanup completed successfully', {
      deviationId,
      filesDeleted: files.length,
      bytesFreed,
    });

    return { filesDeleted: files.length, bytesFreed };
  }),
  {
    connection: queueRedis,
    concurrency: 3, // Process 3 cleanup jobs concurrently
  }
);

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

// Event handlers for monitoring
storageCleanupQueue.on('error', logQueueError('Storage Cleanup'));
storageCleanupWorker.on('error', logQueueError('Storage Cleanup'));
storageCleanupWorker.on('completed', (job) => {
  const logger = StructuredLogger.createJobLogger(job);
  logger.info('Storage cleanup job completed', {
    deviationId: job.data.deviationId,
    filesDeleted: job.returnvalue?.filesDeleted,
    bytesFreed: job.returnvalue?.bytesFreed,
  });
});

storageCleanupWorker.on('failed', (job, error) => {
  if (job) {
    const logger = StructuredLogger.createJobLogger(job);
    logger.error('Storage cleanup job failed', error, {
      deviationId: job.data.deviationId,
      attemptsMade: job.attemptsMade,
      maxAttempts: job.opts.attempts,
    });
  }
});

storageCleanupWorker.on('stalled', (jobId) => {
  console.error(`Storage cleanup job ${jobId} has stalled`);
});
