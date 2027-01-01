# Architecture Patterns

**Purpose:** Key design patterns and their implementations
**Last Updated:** 2026-01-05 (v0.1.0-alpha.5)

---

## 1. Microservice Publisher Pattern

**Problem:** Long-running publishing jobs (30+ seconds) block API server, and crashes affect all requests.

**Solution:** Dedicated worker microservice for job processing.

**Implementation:**

```
Backend API → BullMQ Queue (Redis) → Publisher Worker
                                            ↓
                                      DeviantArt API
```

**Benefits:**

- **Fault Isolation:** Publisher crashes don't affect API
- **Independent Scaling:** Scale workers based on queue depth
- **Resource Isolation:** CPU-intensive jobs don't block API threads
- **Zero-Downtime Deploys:** Update publisher while API serves requests
- **Graceful Shutdown:** Running jobs finish before the process exits

**Key Files:**

- `apps/isekai-publisher/src/index.ts` - Worker lifecycle
- `apps/isekai-publisher/src/queues/deviation-publisher.ts` - Main job processor

**ADR:** `.context/decisions/001-microservice-publisher.md`

---

## 2. Execution Lock Pattern

**Problem:** Multiple automation executions or publisher workers can process the same deviation simultaneously, causing duplicate DeviantArt posts.

**Solution:** UUID-based optimistic locking with execution version counter.

**Implementation:**

```typescript
// Step 1: Acquire lock (atomic)
const lockId = randomUUID();
const locked = await prisma.deviation.updateMany({
  where: {
    id: deviationId,
    status: 'scheduled',
    executionLockId: null, // ← CRITICAL: Only if unlocked
  },
  data: {
    executionLockId: lockId,
    executionLockedAt: new Date(),
    executionVersion: { increment: 1 }, // ← Optimistic locking
  },
});

if (locked.count === 0) {
  // Already locked by another process
  return null;
}

// Step 2: Do work
try {
  await publishToDeviantArt(deviation);

  // Step 3: Release lock and update status (verify still own lock)
  await prisma.deviation.update({
    where: {
      id: deviationId,
      executionLockId: lockId, // ← Verify ownership
    },
    data: {
      status: 'published',
      executionLockId: null,
      publishedAt: new Date(),
    },
  });
} catch (error) {
  // Release lock on failure
  await prisma.deviation.update({
    where: { id: deviationId, executionLockId: lockId },
    data: { executionLockId: null },
  });
  throw error;
}
```

**Why `updateMany` instead of `update`:**

- `updateMany` returns `{ count: number }` - can detect if lock acquisition failed
- `update` throws error if row doesn't match - harder to distinguish "not found" from "already locked"

**Lock Cleanup:**
Stale locks (>1 hour old) are cleaned every 30 minutes by `lock-cleanup` job.

**Key Files:**

- `apps/isekai-publisher/src/jobs/auto-scheduler.ts:150-200`
- `apps/isekai-publisher/src/queues/deviation-publisher.ts:50-100`
- `apps/isekai-publisher/src/jobs/lock-cleanup.ts`

**ADR:** `.context/decisions/002-execution-locks.md`

---

## 3. Retry Pattern

**Problem:** A failed publish must be retried late enough to outlast an outage, but not forever.

**Solution:** The error's category decides the delay and the number of tries (`apps/isekai-publisher/src/lib/error-categorizer.ts`).

- The worker's `settings.backoffStrategy` is `publishBackoff`; jobs carry `backoff: { type: 'custom' }`. Never put a function in the job options: BullMQ stores them as JSON and drops it without an error.
- `retryCount` on the deviation counts a try before it starts, so a worker that dies also uses one up. Recovery keeps the count; scheduling the post again resets it.
- After `PUBLISHER_MAX_ATTEMPTS` tries, or fewer for some categories, `stopPublishing` ends the post with its reason.
- A rate limit is not a failed try. See `.context/decisions/003-rate-limits.md`.

---

## 4. Adaptive Rate Limiter Pattern

**Problem:** Fixed delays are either too slow (wasted time) or too fast (trigger 429s).

**Solution:** Dynamic delay that decreases on success, increases on failure.

**Algorithm:**

```typescript
class AdaptiveRateLimiter {
  private baseDelay = 3000; // Start at 3 seconds
  private maxDelay = 300000; // Cap at 5 minutes

  async shouldAllowRequest(userId: string) {
    const state = await this.getState(userId);

    // Check Retry-After header from DeviantArt
    if (state.retryAfter && state.retryAfter > Date.now()) {
      const waitMs = state.retryAfter - Date.now();
      return { allowed: false, waitMs }; // The worker delays this job
    }

    // Adaptive delay with jitter since the account's last request
    const waitMs = state.lastRequestTime + this.addJitter(state.baseDelay) - Date.now();
    return waitMs > 0 ? { allowed: false, waitMs } : { allowed: true };
  }

  recordSuccess(userId: string) {
    // Decrease delay by 10% on success
    state.baseDelay *= 0.9;
    state.baseDelay = Math.max(state.baseDelay, this.baseDelay);
    state.consecutiveSuccesses++;
    state.consecutiveFailures = 0;
  }

  recordFailure(userId: string, retryAfterHeader?: string) {
    // Double delay on 429 failure
    state.baseDelay *= 2.0;
    state.baseDelay = Math.min(state.baseDelay, this.maxDelay);
    state.consecutiveFailures++;
    state.consecutiveSuccesses = 0;

    // Parse Retry-After header
    if (retryAfterHeader) {
      state.retryAfter = Date.now() + this.parseRetryAfter(retryAfterHeader) * 1000;
    }

    return retryAfterMs || this.addJitter(state.baseDelay); // How long to wait
  }

  addJitter(delay: number): number {
    // Add ±20% randomization
    const jitter = delay * 0.2;
    return delay + (Math.random() * 2 - 1) * jitter;
  }
}
```

**Retry-After Header Parsing:**
Supports both formats:

- `Retry-After: 120` (seconds)
- `Retry-After: Wed, 21 Oct 2026 07:28:00 GMT` (HTTP-date)

**Redis Coordination (v0.1.0-alpha.3+):**
State stored in Redis for cross-worker coordination:

```typescript
await redis.set(`rate-limit:${userId}`, JSON.stringify(state), 'EX', 3600);
```

**Key Files:**

- `apps/isekai-publisher/src/lib/rate-limiter.ts`

---

## 5. Job Recovery Patterns

**Problem:** Workers crash, containers restart, jobs get stuck in "active" state permanently.

**Solutions:**

### A. Stuck Job Recovery (every 5 minutes)

```typescript
async function recoverStuckJobs() {
  const jobs = await deviationQueue.getActive();

  for (const job of jobs) {
    const stalledTime = Date.now() - job.processedOn;

    if (stalledTime > JOB_TIMEOUT) {
      console.log(`[Recovery] Job ${job.id} stalled for ${stalledTime}ms`);

      // Release execution lock
      await prisma.deviation.updateMany({
        where: {
          id: job.data.deviationId,
          executionLockId: { not: null },
        },
        data: { executionLockId: null },
      });

      // Requeue job (BullMQ handles this internally)
      await job.moveToFailed(new Error('Job stalled'), true);
    }
  }
}
```

### B. Past-Due Recovery (every 10 minutes)

Finds posts still `scheduled` or `publishing` after their publish time and looks at their job:

- Waiting, delayed or active: leave it alone. It may be waiting out a retry delay or a long `Retry-After`.
- Missing, completed or failed: queue the post again after the delay its count of tries calls for, or end it when the tries are used up. Never reset `retryCount`.

### C. Lock Cleanup (every 30 minutes)

```typescript
async function cleanupStaleLocks() {
  const oneHourAgo = new Date(Date.now() - 3600000);

  const result = await prisma.deviation.updateMany({
    where: {
      executionLockId: { not: null },
      executionLockedAt: { lte: oneHourAgo }, // Locked > 1 hour ago
    },
    data: {
      executionLockId: null,
      executionLockedAt: null,
    },
  });

  console.log(`[Cleanup] Released ${result.count} stale locks`);
}
```

**Key Files:**

- `apps/isekai-publisher/src/jobs/stuck-job-recovery.ts`
- `apps/isekai-publisher/src/jobs/past-due-recovery.ts`
- `apps/isekai-publisher/src/jobs/lock-cleanup.ts`

---

## 6. Cache Strategy Pattern

**Problem:** Repeated API calls to DeviantArt for gallery/browse data are slow and hit rate limits.

**Solution:** Redis cache with stale-while-revalidate pattern.

**Implementation:**

```typescript
async function getGalleries(userId: string, forceRefresh = false) {
  const cacheKey = `galleries:${userId}`;

  if (!forceRefresh) {
    // Try cache first
    const cached = await redis.get(cacheKey);
    if (cached) {
      const { data, cachedAt } = JSON.parse(cached);
      const age = Date.now() - cachedAt;

      if (age < FRESH_TTL) {
        // Fresh cache (< 5 minutes)
        return data;
      } else if (age < STALE_TTL) {
        // Stale but usable (< 2 hours)
        // Return stale, revalidate in background
        this.revalidateInBackground(userId);
        return data;
      }
    }
  }

  // Cache miss or too old - fetch fresh
  const fresh = await deviantArtApi.getGalleries(userId);

  await redis.set(cacheKey, JSON.stringify({ data: fresh, cachedAt: Date.now() }), 'EX', STALE_TTL);

  return fresh;
}
```

**TTL Configuration:**

- **Fresh**: 5 minutes (return immediately)
- **Stale**: 2 hours (return but revalidate)
- **Expired**: > 2 hours (force fetch)

**Database Cache Models (v0.1.0-alpha.1+):**

- `GalleryCache` - Persistent cache with TTL
- `BrowseCache` - Browse results cache

---

## 7. Storage Abstraction Pattern

**Problem (v0.1.0-alpha.3):** Hardcoded Cloudflare R2 prevents using AWS S3 or MinIO for development/self-hosting.

**Solution:** Abstract storage interface with multiple backends.

**Interface:**

```typescript
interface StorageService {
  upload(file: Buffer, key: string, contentType: string): Promise<void>;
  getPresignedUrl(
    key: string,
    operation: 'getObject' | 'putObject',
    expiresIn?: number
  ): Promise<string>;
  delete(key: string): Promise<void>;
  deleteMany(keys: string[]): Promise<void>;
}
```

**Factory Pattern:**

```typescript
export function getStorageService(): StorageService {
  const endpoint = process.env.S3_ENDPOINT;

  if (endpoint?.includes('r2.cloudflarestorage.com')) {
    return new R2StorageService();
  } else if (endpoint?.includes('amazonaws.com')) {
    return new S3StorageService();
  } else {
    return new MinIOStorageService(); // Self-hosted
  }
}
```

**Multi-Tenant Support (v0.1.0-alpha.3+):**

```typescript
class StorageService {
  private getKey(key: string): string {
    const prefix = process.env.S3_PATH_PREFIX || '';
    return prefix ? `${prefix}/${key}` : key;
  }

  async upload(file: Buffer, key: string) {
    const fullKey = this.getKey(key); // tenant-abc123/deviations/...
    await this.s3.putObject({ Bucket: this.bucket, Key: fullKey, Body: file });
  }
}
```

**Key Files:**

- `apps/isekai-backend/src/lib/storage.ts`
- `apps/isekai-publisher/src/lib/storage.ts`

---

## 8. Session Store

Sessions are kept in Redis. `SESSION_STORE=postgres` keeps them in Postgres instead (`apps/isekai-backend/src/lib/session-store.ts`).

The setting alone decides. The API never switches to the other store when Redis is down, because that store does not know the sessions: everyone would be logged out, and again when Redis is back. Until Redis is back, requests with a session get a 503 (see "Without Redis" in `.context/env.md`).

**Key Files:**

- `apps/isekai-backend/src/lib/session-store.ts`

---

## 9. Post Count Guard Pattern

**Problem:** Job retries can increment user's `postCount` multiple times for the same deviation.

**Solution:** Idempotency flag on deviation model.

**Implementation:**

```typescript
// In publisher worker after successful publish
if (!deviation.postCountIncremented) {
  await prisma.user.update({
    where: { id: deviation.userId },
    data: { postCount: { increment: 1 } },
  });

  await prisma.deviation.update({
    where: { id: deviation.id },
    data: { postCountIncremented: true }, // Guard flag
  });
}
```

**Why Important:**

- BullMQ retries jobs on failure (up to 7 attempts)
- Without guard, user's postCount increments 7 times
- Breaks analytics and metrics

**Key Files:**

- `apps/isekai-publisher/src/queues/deviation-publisher.ts:200`

---

## 10. Graceful Shutdown Pattern

**Problem:** Killing a process in the middle of its work loses an upload or leaves a post half published.

Every service stops in one way, `handleShutdown` in `packages/shared/src/service/shutdown.ts`:

1. On `SIGTERM` or `SIGINT` it takes no new work and lets the running work finish. The API answers the requests it already has, uploads included.
2. Then it closes the queues, Redis and Postgres, and exits with 0.
3. At the limit, or at a second signal, it gives up what still runs and exits with 1. The limit is 60 seconds for the API and the media worker and 120 for the publisher. `SHUTDOWN_LIMIT_SECONDS` changes it.

`stop_grace_period` in the compose files must be at least 10 seconds longer than the limit. Otherwise Docker kills the process first.

See "Graceful Shutdown" in `.context/workers/publisher.md` for posts that do not finish in time.

**Key Files:**

- `packages/shared/src/service/shutdown.ts`
- `packages/shared/src/publisher/held-posts.ts`
- `apps/isekai-backend/src/lib/request-drain.ts`

---

## Related Files

- `.context/architecture/overview.md` - System architecture
- `.context/architecture/dependencies.md` - Tech stack
- `.context/decisions/` - ADRs explaining pattern choices
- `.context/boundaries.md` - What not to modify (execution locks, retry limits, etc.)
- `.context/anti-patterns.md` - Common mistakes violating these patterns
