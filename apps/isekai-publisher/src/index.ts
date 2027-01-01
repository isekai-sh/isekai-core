/**
 * Isekai Publisher Worker - Dedicated microservice for processing DeviantArt publishing jobs
 *
 * This service runs independently from the API server, providing:
 * - Fault isolation (crashes don't affect API)
 * - Independent scaling (scale based on queue depth)
 * - Zero-downtime deployments
 * - Simplified monitoring and debugging
 *
 * Architecture:
 * - Connects to shared Redis (BullMQ job queue)
 * - Connects to shared PostgreSQL (deviation state)
 * - No direct HTTP communication with API
 * - Health check endpoint for monitoring
 *
 * It starts and keeps running without Redis or Postgres: work waits until they are back.
 */

import '@isekai/shared'; // Load config from root .env (single source of truth)
import './lib/env.js'; // Validate environment variables before anything else
import type { Server } from 'node:http';
import express from 'express';
import { releaseHeldPosts } from '@isekai/shared';
import { closeDatabase, prisma } from '@isekai/shared/db';
import { closeRedis, pingRedis } from '@isekai/shared/redis';
import {
  handleShutdown,
  healthHandler,
  readyHandler,
  shutdownLimitMs,
} from '@isekai/shared/service';
import {
  deviationPublisherQueue,
  deviationPublisherWorker,
  stopPublisherMetrics,
} from './queues/deviation-publisher.js';
import {
  scheduleTokenMaintenance,
  tokenMaintenanceQueue,
  tokenMaintenanceWorker,
} from './queues/token-maintenance.js';
import { storageCleanupQueue, storageCleanupWorker } from './queues/storage-cleanup.js';
import { trashPurgeQueue, trashPurgeWorker } from './queues/trash-purge.js';
import { generationQueue, generationWorker } from './queues/generation.js';
import { queueRedis } from './lib/queue-redis.js';
import { stopBackgroundJobs } from './jobs/background.js';
import { startStuckJobRecovery } from './jobs/stuck-job-recovery.js';
import { startPastDueRecovery } from './jobs/past-due-recovery.js';
import { startLockCleanup } from './jobs/lock-cleanup.js';
import { startStashRefresh } from './jobs/stash-refresh.js';
import { startAutoScheduler } from './jobs/auto-scheduler.js';
import { startPauseResume } from './jobs/pause-resume.js';
import { startTrashSweeper } from './jobs/trash-sweeper.js';
import { startGenerationScheduler } from './jobs/generation-scheduler.js';
import { startAgentActivityCleanup } from './jobs/agent-activity-cleanup.js';
import { startAgentRequestExpiry } from './jobs/agent-request-expiry.js';
import { startGenerationHistory } from './jobs/generation-history.js';
import {
  countStorageDeletions,
  startStorageDeletions,
  stopStorageDeletions,
} from './jobs/storage-deletions.js';
import { env } from './lib/env.js';
import { countActiveJobs } from './lib/active-jobs.js';
import { waitForWork } from './lib/running-jobs.js';

const SERVICE = 'isekai-publisher';

/** A post with several large files takes minutes. At the limit it is given up safely. */
const SHUTDOWN_LIMIT_MS = shutdownLimitMs(120);

const workers = [
  deviationPublisherWorker,
  tokenMaintenanceWorker,
  storageCleanupWorker,
  trashPurgeWorker,
  generationWorker,
];
const queues = [
  deviationPublisherQueue,
  tokenMaintenanceQueue,
  storageCleanupQueue,
  trashPurgeQueue,
  generationQueue,
];

let healthCheckServer: Server | undefined;

const shutdown = handleShutdown({
  name: 'Publisher',
  limitMs: SHUTDOWN_LIMIT_MS,
  drain: async () => {
    // A worker that closes takes no new job and waits for the ones it runs
    const isDone = await waitForWork(
      Promise.all([
        stopBackgroundJobs(),
        stopStorageDeletions(),
        ...workers.map((worker) => worker.close()),
      ])
    );
    if (isDone) {
      await stopPublisherMetrics();
      await Promise.all(queues.map((queue) => queue.close()));
      await closeRedis(queueRedis);
    }
    await closeDatabase();
    healthCheckServer?.close();
  },
  release: () => releaseHeldPosts(prisma),
});

function startHealthCheckServer() {
  if (!env.HEALTH_CHECK_ENABLED) return;

  const app = express();

  app.get('/health', healthHandler(SERVICE));

  app.get(
    '/ready',
    readyHandler(SERVICE, {
      database: () => prisma.$queryRaw`SELECT 1`,
      redis: () => pingRedis(queueRedis),
      workers: () => !shutdown.isStopping() && workers.every((worker) => worker.isRunning()),
    })
  );

  // Metrics endpoint (Prometheus-compatible). A number that cannot be read is NaN.
  app.get('/metrics', async (_req, res) => {
    const [activeJobs, deletions] = await Promise.all([
      countActiveJobs(queueRedis, queues).catch(() => NaN),
      countStorageDeletions().catch(() => ({ pending: NaN, failing: NaN })),
    ]);

    res.set('Content-Type', 'text/plain');
    res.send(
      `
# HELP publisher_active_jobs Number of jobs currently being processed
# TYPE publisher_active_jobs gauge
publisher_active_jobs ${activeJobs}

# HELP publisher_uptime_seconds Uptime of the publisher service in seconds
# TYPE publisher_uptime_seconds counter
publisher_uptime_seconds ${Math.floor(process.uptime())}

# HELP publisher_storage_deletions_pending Stored objects waiting to be deleted
# TYPE publisher_storage_deletions_pending gauge
publisher_storage_deletions_pending ${deletions.pending}

# HELP publisher_storage_deletions_failing Stored objects that could not be deleted several times
# TYPE publisher_storage_deletions_failing gauge
publisher_storage_deletions_failing ${deletions.failing}
`.trim()
    );
  });

  healthCheckServer = app.listen(env.HEALTH_CHECK_PORT);
}

process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  shutdown.fail('uncaught exception');
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason);
});

async function startPublisher() {
  startHealthCheckServer();
  startStuckJobRecovery();
  startPastDueRecovery();
  startLockCleanup();
  startStashRefresh();
  startPauseResume();
  startAutoScheduler();
  startTrashSweeper();
  startGenerationScheduler();
  startAgentActivityCleanup();
  startAgentRequestExpiry();
  startGenerationHistory();
  startStorageDeletions();
  await scheduleTokenMaintenance(); // Waits for Redis

  console.log(`Publisher ready (${env.NODE_ENV})`);
}

startPublisher().catch((error) => {
  if (shutdown.isStopping()) return;
  console.error('Publisher startup failed:', error);
  process.exit(1);
});
