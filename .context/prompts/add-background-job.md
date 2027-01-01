# Prompt: Add Background Job

**Purpose:** Guide for adding a new cron job or queue worker to Isekai Core

---

## Prerequisites

- [ ] Publisher service running
- [ ] Redis connection available
- [ ] Job requirements defined

---

## Step 1: Choose Job Type

**Cron Job** - Runs on a schedule (e.g., every 5 minutes)

- Use for: Periodic cleanup, maintenance tasks
- Example: Lock cleanup, past-due recovery

**Queue Worker** - Processes jobs from queue

- Use for: User-triggered async tasks
- Example: Deviation publishing, token refresh

---

## Step 2: Create Cron Job

**Location:** `apps/isekai-publisher/src/jobs/my-job.ts`

```typescript
/*
 * Copyright (C) 2025 Isekai
 * AGPL-3.0 License
 */

import { prisma } from '../db';
import { runAfterStart, runOnCron } from './background.js';

export async function myJob() {
  console.log('[my-job] Starting...');

  try {
    // Perform job logic
    const result = await prisma.myModel.updateMany({
      where: {
        /* condition */
      },
      data: {
        /* updates */
      },
    });

    console.log(`[my-job] Processed ${result.count} items`);
  } catch (error) {
    console.error('[my-job] Error:', error);
  }
}

// Every 10 minutes, and once after the start. A stop waits for the current run.
export function startMyJob() {
  runOnCron('My Job', '*/10 * * * *', myJob);
  runAfterStart('My Job', 5_000, 'the first run', myJob);
}
```

---

## Step 3: Create Queue Worker

**Location:** `apps/isekai-publisher/src/queues/my-queue.ts`

```typescript
import { Queue, Worker } from 'bullmq';
import { logQueueError } from '@isekai/shared/redis';
import { queueRedis } from '../lib/queue-redis.js';
import { counted } from '../lib/running-jobs.js';

interface MyJobData {
  itemId: string;
  userId: string;
}

// Create queue (for enqueuing jobs)
export const myQueue = new Queue<MyJobData>('my-queue', {
  connection: queueRedis,
});

// Create worker (for processing jobs)
export const myWorker = new Worker<MyJobData>(
  'my-queue',
  counted(async (job) => {
    console.log(`Processing job ${job.id}:`, job.data);

    const { itemId, userId } = job.data;

    // Process job
    await processItem(itemId, userId);

    return { success: true };
  }),
  {
    connection: queueRedis,
    concurrency: 3, // Process 3 jobs concurrently
  }
);

// Error handling
myQueue.on('error', logQueueError('My Queue'));
myWorker.on('error', logQueueError('My Queue'));
myWorker.on('failed', (job, error) => {
  console.error(`Job ${job?.id} failed:`, error);
});

myWorker.on('completed', (job) => {
  console.log(`Job ${job.id} completed`);
});
```

---

## Step 4: Register Job in Publisher

**File:** `apps/isekai-publisher/src/index.ts`

```typescript
// For cron jobs
import { startMyJob } from './jobs/my-job'; // Call it in startPublisher()

// For queue workers
import { myQueue, myWorker } from './queues/my-queue';

// A stop closes everything in these two lists. Do not listen for signals yourself.
const workers = [/* ... */ myWorker];
const queues = [/* ... */ myQueue];
```

---

## Step 5: Enqueue Jobs from API

**File:** `apps/isekai-backend/src/routes/my-endpoint.ts`

```typescript
import { myQueue } from '@isekai/shared/queues/my-queue';

router.post(
  '/process',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.session.user!.id;
    const { itemId } = req.body;

    // Enqueue job
    await myQueue.add('process-item', {
      itemId,
      userId,
    });

    res.json({ message: 'Job enqueued' });
  })
);
```

---

## Checklist

- [ ] Job logic implemented
- [ ] Error handling added
- [ ] Logging included
- [ ] Job registered in publisher index.ts
- [ ] Queue and worker added to the lists in index.ts, processor wrapped in `counted`
- [ ] Documentation updated in .context/workers/background-jobs.md
- [ ] Tested locally

---

## Related Documentation

- `.context/workers/publisher.md`
- `.context/workers/background-jobs.md`
