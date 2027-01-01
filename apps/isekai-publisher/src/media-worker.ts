import 'dotenv/config';
import express from 'express';
import { envFlag, serverTimeZone } from '@isekai/shared/env';
import { closeDatabase, prisma } from '@isekai/shared/db';
import { closeRedis, pingRedis } from '@isekai/shared/redis';
import {
  handleShutdown,
  healthHandler,
  readyHandler,
  shutdownLimitMs,
} from '@isekai/shared/service';
import { thumbnailWorker } from './queues/thumbnails.js';
import { thumbnailQueue } from './lib/thumbnail-queue.js';
import { queueRedis } from './lib/queue-redis.js';
import { waitForWork } from './lib/running-jobs.js';
import { startThumbnailReconciler, stopThumbnailReconciler } from './jobs/thumbnail-reconciler.js';

// Fail at startup, not on the first job, if a setting cannot be read.
envFlag('S3_FORCE_PATH_STYLE', false);
serverTimeZone();

const SERVICE = 'isekai-media-worker';
const port = parseInt(process.env.MEDIA_HEALTH_PORT || '8001', 10);
const app = express();

const shutdown = handleShutdown({
  name: 'Media worker',
  limitMs: shutdownLimitMs(60),
  // A thumbnail that is cut off is made again once its lease has run out
  drain: async () => {
    const isDone = await waitForWork(
      Promise.all([stopThumbnailReconciler(), thumbnailWorker.close()])
    );
    if (isDone) {
      await thumbnailQueue.close();
      await closeRedis(queueRedis);
    }
    await closeDatabase();
    server.close();
  },
});

app.get('/health', healthHandler(SERVICE));

app.get(
  '/ready',
  readyHandler(SERVICE, {
    database: () => prisma.$queryRaw`SELECT 1`,
    redis: () => pingRedis(queueRedis),
    workers: () => !shutdown.isStopping() && thumbnailWorker.isRunning(),
  })
);

app.get('/metrics', async (_req, res) => {
  // The queue would wait for Redis
  if (queueRedis.status !== 'ready') {
    res.status(503).type('text/plain').send('Redis is not connected');
    return;
  }
  const counts = await thumbnailQueue.getJobCounts(
    'active',
    'waiting',
    'delayed',
    'completed',
    'failed'
  );
  res.type('text/plain').send(
    Object.entries(counts)
      .map(([state, count]) => `isekai_thumbnail_jobs{state="${state}"} ${count}`)
      .join('\n')
  );
});

const server = app.listen(port, () => {
  console.log(`[Media worker] Health server listening on ${port}`);
});
startThumbnailReconciler();
