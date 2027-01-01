# Publisher Worker - Microservice Architecture

**Purpose:** Dedicated worker microservice for background job processing
**Last Updated:** 2026-01-05 (v0.1.0-alpha.5)
**Location:** `apps/isekai-publisher/`

---

## Overview

**What:** Independent Node.js microservice that processes DeviantArt publishing jobs, token maintenance, and cleanup tasks.

**Why Separate from API:**

1. **Fault Isolation:** Publisher crashes don't affect API
2. **Independent Scaling:** Scale based on queue depth, not HTTP traffic
3. **Resource Isolation:** CPU-intensive jobs don't block API requests
4. **Zero-Downtime Deploys:** Update publisher while API serves requests
5. **Simplified Monitoring:** Dedicated health checks and metrics

**Communication:**

- **NO HTTP calls to API** - uses shared PostgreSQL database
- **Shared Redis** - BullMQ job queue
- **Shared Storage** - S3-compatible (R2/S3/MinIO)

---

## Architecture

### Process Structure

```
Main Process (apps/isekai-publisher/src/index.ts)
│
├─ Health Check Server (Express, port 8000)
│   ├─ GET /health (liveness probe)
│   ├─ GET /ready (readiness probe)
│   └─ GET /metrics (Prometheus metrics)
│
├─ Queue Workers (BullMQ)
│   ├─ deviation-publisher (concurrency: 5)
│   ├─ token-maintenance (concurrency: 1)
│   └─ r2-cleanup (concurrency: 2, planned)
│
├─ Background Jobs (node-cron)
│   ├─ auto-scheduler (every 5 minutes)
│   ├─ stuck-job-recovery (every 5 minutes)
│   ├─ past-due-recovery (every 10 minutes)
│   └─ lock-cleanup (every 30 minutes)
│
└─ Shutdown (see below)
    └─ up to 120 seconds to finish running jobs
```

### Health Check Server

**Purpose:** Provides liveness and readiness probes for container orchestration

**Endpoints:**

#### GET /health (Liveness)

Checks if process is running and responsive.

```typescript
{
  "status": "healthy",
  "service": "isekai-publisher",
  "uptime": 3600,  // seconds
  "timestamp": "2025-01-05T12:00:00.000Z"
}
```

It looks at nothing else. **When to use:** anything that restarts the container when the check fails, such as a Kubernetes liveness probe.

#### GET /ready (Readiness)

Checks Postgres, Redis and the workers, with two seconds for each. **Returns 503** if one fails. The reason is only in the log, once per outage.

```typescript
{
  "status": "ready", // or "not_ready"
  "service": "isekai-publisher",
  "checks": { "database": true, "redis": true, "workers": true },
  "timestamp": "2025-01-05T12:00:00.000Z"
}
```

**When to use:** to see whether the service can work, and to wait for it. Do not restart it when this fails: a restart does not bring Redis or Postgres back, and the publisher recovers by itself.

The media worker has the same endpoints on port 8001, and the API has `/api/health` and `/api/ready`.

#### GET /metrics (Prometheus)

Prometheus-compatible metrics export.

```text
# HELP publisher_active_jobs Number of jobs currently being processed
# TYPE publisher_active_jobs gauge
publisher_active_jobs 3

# HELP publisher_uptime_seconds Uptime of the publisher service in seconds
# TYPE publisher_uptime_seconds counter
publisher_uptime_seconds 3600
```

The active jobs are counted in Redis, over all queues and publisher processes. A number that cannot be read is `NaN`.

**Future Metrics:**

- `publisher_jobs_completed_total{status="success|failed"}`
- `publisher_job_duration_seconds{queue="deviation|token"}`

---

## Queue Workers

### 1. Deviation Publisher Worker

**Queue:** `deviation-publisher`
**Concurrency:** 5 (processes 5 jobs simultaneously)
**Location:** `apps/isekai-publisher/src/queues/deviation-publisher.ts`

**Purpose:** Publishes scheduled deviations to DeviantArt

**Job Flow:**

```
1. Dequeue job (deviationId)
2. Acquire execution lock (UUID-based)
3. Fetch deviation + files from database
4. Get user's valid access token
5. Ask the rate limiter; if it refuses, delay the job
6. Upload files to DeviantArt (Stash API)
7. Submit metadata (Publish API)
8. Update deviation status → published
9. Release execution lock
10. Record success metrics
```

**Error Handling:**

- **429 Rate Limit:** Delay this job by `Retry-After`, without using an attempt
- **Network or Server Error:** 6 tries over about 38 minutes
- **Refresh token expired:** Keep the post scheduled until the artist reconnects
- **Other Error:** Up to 3 tries, by category
- **Out of tries:** `failed`, on the Failed page. A draft that only went to Sta.sh is a draft again

**Retry Configuration:**

```typescript
{
  attempts: 7,
  backoff: {
    type: 'custom', // publishBackoff, in the worker's settings
  }
}
```

### 2. Token Maintenance Worker

**Queue:** `token-maintenance`
**Concurrency:** 1 (sequential processing)
**Location:** `apps/isekai-publisher/src/queues/token-maintenance.ts`

**Purpose:** Proactively refresh OAuth tokens before 90-day expiry

**Job Flow:** Refresh each account that is due and log the results. Accounts that fail are
counted as `reauthRequired`; the banner in the app asks the artist to reconnect.

**Schedule:** Every 10 minutes for accounts with enabled automations or scheduled posts, daily for
refresh tokens that expire within 60 days.

**Critical:** This prevents users losing access after 90 days.

### 3. R2 Cleanup Worker (Planned)

**Queue:** `r2-cleanup`
**Concurrency:** 2
**Status:** Database model exists, worker not implemented

**Purpose:** Delete orphaned files from S3-compatible storage

**Planned Logic:**

1. Find DeviationFiles deleted > 7 days ago
2. Delete corresponding S3 objects
3. Purge DeviationFile records

---

## Background Jobs (Cron)

### 1. Auto-Scheduler

**Schedule:** Every 5 minutes
**Location:** `apps/isekai-publisher/src/jobs/auto-scheduler.ts`

**Purpose:** Execute automation workflows - select drafts and schedule them

**See:** `.context/features/automation.md` for detailed workflow

**Brief Flow:**

```
1. Find enabled automations
2. For each automation:
   a. Acquire execution lock
   b. Check schedule rules (should run now?)
   c. Select drafts based on strategy (random, fifo, lifo)
   d. Apply default values (tags, description, etc.)
   e. Calculate schedule time + jitter
   f. Update deviations → scheduled status
   g. Optionally add to sale queue
   h. Release execution lock
   i. Log execution
```

**Execution Lock:**

```typescript
// Prevent concurrent automation runs
if (automation.isExecuting) {
  console.log('Automation already executing, skipping');
  return;
}

await prisma.automation.update({
  where: { id: automation.id },
  data: { isExecuting: true, lastExecutionLock: new Date() },
});

try {
  // Execute automation logic
  await scheduleDeviations(automation);
} finally {
  await prisma.automation.update({
    where: { id: automation.id },
    data: { isExecuting: false },
  });
}
```

### 2. Stuck Job Recovery

**Schedule:** Every 5 minutes
**Location:** `apps/isekai-publisher/src/jobs/stuck-job-recovery.ts`

**Purpose:** Detect and recover jobs stuck in "active" state due to worker crashes

**Logic:**

```typescript
const JOB_TIMEOUT = 10 * 60 * 1000; // 10 minutes

async function recoverStuckJobs() {
  const jobs = await deviationQueue.getActive();

  for (const job of jobs) {
    const stalledTime = Date.now() - job.processedOn;

    if (stalledTime > JOB_TIMEOUT) {
      console.log(`[Recovery] Job ${job.id} stalled for ${stalledTime}ms`);

      // Release execution lock in database
      await prisma.deviation.updateMany({
        where: {
          id: job.data.deviationId,
          executionLockId: { not: null },
        },
        data: { executionLockId: null, executionLockedAt: null },
      });

      // Move job to failed (BullMQ will retry)
      await job.moveToFailed(new Error('Job stalled - recovered'), true);
    }
  }
}
```

**Why Needed:**
Worker crashes leave jobs in "active" forever without recovery.

**Max Stalled Count:**
BullMQ automatically moves jobs to failed after 2 stall recoveries.

### 3. Past-Due Recovery

**Schedule:** Every 10 minutes
**Location:** `apps/isekai-publisher/src/jobs/past-due-recovery.ts`

**Purpose:** Queue deviations whose `actualPublishAt` has passed and that have no job left

**Logic:** See "Job Recovery Patterns" in `.context/architecture/patterns.md`.

**Why Needed:**

- Worker downtime during scheduled time
- Queue backlog causes delay
- Clock skew between servers

**Runs Frequently:**
1-minute interval ensures minimal delay for time-sensitive posts.

### 4. Lock Cleanup

**Schedule:** Every 30 minutes
**Location:** `apps/isekai-publisher/src/jobs/lock-cleanup.ts`

**Purpose:** Clear stale execution locks (>1 hour old)

**Logic:**

```typescript
async function cleanupStaleLocks() {
  const oneHourAgo = new Date(Date.now() - 3600000);

  // Find locks older than 1 hour
  const result = await prisma.deviation.updateMany({
    where: {
      executionLockId: { not: null },
      executionLockedAt: { lte: oneHourAgo },
    },
    data: {
      executionLockId: null,
      executionLockedAt: null,
    },
  });

  console.log(`[Cleanup] Released ${result.count} stale locks`);
}
```

**Why Needed:**
Safety net for locks that weren't properly released (unexpected crashes, bugs).

**Conservative Timeout:**
1 hour ensures legitimate long-running jobs aren't interrupted.

### 5. Generation

**Schedule:** generators every minute, unfinished runs every 5 seconds, history daily at 03:41
**Location:** `generation-scheduler.ts` and `generation-history.ts` in `apps/isekai-publisher/src/jobs/`, rules in `packages/shared/src/generation/`

- **Failures:** every run ends through `finishGenerationRun`, which counts failures in a row on the generator, whatever the error. An automatic generator waits 5 minutes after the first and 30 after the second. After the third it is paused with the reason, the rest of its batch is cancelled, and it stays paused until Resume. A completed run ends the count.
- **Offline servers:** every enabled server is asked once a minute, and the connection keeps when it last answered and since when it has not. Meanwhile no runs are created. Waiting runs become `timed_out` after the generator's `timeoutMinutes` (180), which does not count as a failure. A run that ComfyUI accepted but does not finish in that time does count.
- **Prompt ids:** `comfyPromptIdFor(runId, attempt)`. The first try uses the run id. Every retry gets a new id, because ComfyUI answers a known one with its old result.
- **History:** failed, timed-out and cancelled runs are deleted after 30 days, in batches of 500. Completed runs and runs linked to a post stay. A workflow is stored once per user and hash, and deleted when no run or generator uses it.

---

## Graceful Shutdown

Every service stops in one way, `handleShutdown` in `packages/shared/src/service/shutdown.ts`:

1. On `SIGTERM` or `SIGINT` it takes no new work and lets the running work finish. The API answers the requests it already has, uploads included.
2. Then it closes the queues, Redis and Postgres, and exits with 0.
3. At the limit, or at a second signal, it gives up what still runs and exits with 1. The limit is 60 seconds for the API and the media worker and 120 for the publisher. `SHUTDOWN_LIMIT_SECONDS` changes it.

`stop_grace_period` in the compose files must be at least 10 seconds longer than the limit. Otherwise Docker kills the process first.

**A post that is given up** (`packages/shared/src/publisher/held-posts.ts`) loses its lock first, so no publish call can start any more. Its job goes back to the queue and runs again after 10 seconds.

- If a publish call was running, its file stays `started`. DeviantArt may have published it, so the next worker looks for it in the gallery and never simply sends it again.
- If nothing was sent, the try is not counted.

Without Redis a worker cannot finish closing. If no job runs, the publisher stops after 3 seconds anyway.

**Adding work:** jobs that run by the clock use `jobs/background.ts`, and job processors are wrapped in `counted` (`lib/running-jobs.ts`). A new queue and its worker also go into the lists in `index.ts`. Nothing else may listen for signals.

**Health checks in compose** ask `/ready`. Docker only shows an unhealthy container and does not restart it, so an outage makes no restart loop.

---

## Error Handling

### Uncaught Exceptions

```typescript
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  setTimeout(() => process.exit(1), 5000); // 5s delay for log flush
});
```

**Exits after 5 seconds** to allow logs to flush.

### Unhandled Promise Rejections

```typescript
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled rejection:', reason);
  // Don't exit - log for debugging
});
```

### Worker-Level Error Handling

```typescript
deviationWorker.on('failed', (job, error) => {
  console.error(`Job ${job.id} failed:`, error);
  // BullMQ automatically retries based on job config
});
```

---

## Monitoring & Observability

### Structured Logging

```typescript
console.log(
  JSON.stringify({
    level: 'info',
    message: 'Deviation published',
    deviationId: deviation.id,
    userId: deviation.userId,
    duration: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  })
);
```

**Future:** Integrate with logging service (Datadog, CloudWatch, etc.)

### Metrics Endpoint

**Current (Basic):**

```text
publisher_active_jobs 3
publisher_uptime_seconds 3600
```

**Planned:**

```text
publisher_jobs_completed_total{queue="deviation",status="success"} 1234
publisher_jobs_completed_total{queue="deviation",status="failed"} 45
publisher_job_duration_seconds_bucket{queue="deviation",le="10"} 1000
publisher_job_duration_seconds_bucket{queue="deviation",le="30"} 1200
publisher_job_duration_seconds_bucket{queue="deviation",le="+Inf"} 1234
```

**Prometheus Integration:**

```yaml
# prometheus.yml
scrape_configs:
  - job_name: 'isekai-publisher'
    static_configs:
      - targets: ['publisher:8000']
```

---

## Environment Variables

**Required:**

```bash
DATABASE_URL=postgresql://...
REDIS_URL=redis://...
NODE_ENV=production
DEVIANTART_CLIENT_ID=...
DEVIANTART_CLIENT_SECRET=...
```

**Storage (S3-Compatible):**

```bash
S3_ENDPOINT=https://xxx.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_BUCKET_NAME=isekai-uploads
S3_REGION=auto
S3_PATH_PREFIX=tenant-abc123  # Multi-tenant isolation
```

**Publisher Configuration:**

```bash
PUBLISHER_CONCURRENCY=5
PUBLISHER_MAX_ATTEMPTS=7
PUBLISHER_JOB_TIMEOUT_MS=600000  # 10 minutes
```

**Rate Limiter:**

```bash
RATE_LIMITER_ENABLED=true
RATE_LIMITER_BASE_DELAY_MS=3000
RATE_LIMITER_MAX_DELAY_MS=300000
RATE_LIMITER_JITTER_PERCENT=20
RATE_LIMITER_SUCCESS_DECREASE_FACTOR=0.9
RATE_LIMITER_FAILURE_INCREASE_FACTOR=2.0
```

**Health Checks:**

```bash
HEALTH_CHECK_PORT=8000
HEALTH_CHECK_ENABLED=true
```

---

## Deployment

**Docker:**

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN pnpm install --prod
COPY dist ./dist
CMD ["node", "dist/index.js"]
```

**Docker Compose:**

```yaml
publisher:
  build: ./apps/isekai-publisher
  ports:
    - '8000:8000' # Health checks
  environment:
    DATABASE_URL: ${DATABASE_URL}
    REDIS_URL: ${REDIS_URL}
  depends_on:
    postgres:
      condition: service_healthy
    redis:
      condition: service_healthy
  restart: unless-stopped
  healthcheck:
    test: ['CMD', 'wget', '--spider', 'http://localhost:8000/ready']
    interval: 30s
    timeout: 10s
    retries: 3
```

---

## Scaling

### Horizontal Scaling

**Easy:** Run multiple publisher instances

```yaml
# docker-compose.yml
publisher:
  # ... config
  deploy:
    replicas: 3 # 3 publisher instances
```

**BullMQ Handles Distribution:**

- Each worker picks jobs from shared queue
- Execution locks prevent duplicate processing
- No coordination needed between workers

**When to Scale:**

- Queue backlog growing
- Average job wait time increasing
- High publish volume (>100/hour)

### Vertical Scaling

**Increase Concurrency:**

```bash
PUBLISHER_CONCURRENCY=10  # Process 10 jobs simultaneously
```

**Trade-offs:**

- **More concurrency:** Faster processing, higher risk of rate limits
- **Less concurrency:** Safer, slower processing

**Recommended:** Start at 5, increase gradually while monitoring 429 errors.

---

## Related Files

- `.context/workers/background-jobs.md` - Detailed job documentation
- `.context/features/automation.md` - Auto-scheduler workflow
- `.context/architecture/patterns.md` - Retry and rate limiter patterns
- `.context/decisions/001-microservice-publisher.md` - Why separate microservice
- `apps/isekai-publisher/src/index.ts` - Main entry point
