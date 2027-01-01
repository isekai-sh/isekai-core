# Isekai Publisher Worker

Dedicated microservice for processing DeviantArt publishing jobs. This service is completely separated from the API server to provide fault isolation, independent scaling, and better resource management.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                  Microservices Architecture                 │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌───────────────────────┐      ┌─────────────────────┐   │
│  │ isekai-backend (API)  │      │  isekai-publisher   │   │
│  │   Port: 4000          │      │  Port: 5000 (health)│   │
│  │                       │      │                     │   │
│  │  - Express API        │      │  - BullMQ Worker    │   │
│  │  - Job Enqueueing     │      │  - Job Processing   │   │
│  │  - Auth & Routes      │      │  - DA Publishing    │   │
│  └───────────────────────┘      └─────────────────────┘   │
│              ↓                             ↑               │
│              └──────── Redis Queue ────────┘               │
│                    (BullMQ Coordination)                    │
│                                                             │
│  Shared Resources:                                          │
│  - PostgreSQL (deviation state)                             │
│  - Redis (job queue + cache + rate limits)                  │
└─────────────────────────────────────────────────────────────┘
```

## Features

### Fault Isolation

- **Independent Crash Domains**: Publisher crashes don't affect API, and vice versa
- **Process Separation**: Each service can be restarted independently
- **Error Boundaries**: Uncaught exceptions are contained within the service

### Resilient Publishing

- **Adaptive Rate Limiting**: Smart delays based on DeviantArt Retry-After headers
- **Error Categorization**: 8 error categories with appropriate retry strategies
- **Backoff**: Retry delays by error category, with jitter

### Observability

- **Health Check Endpoints**: `/health`, `/ready`, `/metrics` for monitoring
- **Structured Logging**: JSON logs with correlation IDs for distributed tracing
- **Prometheus Metrics**: Job success/failure rates, latency, error distribution
- **Graceful Shutdown**: Waits for active jobs to complete before exiting

### Scalability

- **Horizontal Scaling**: Run multiple publisher instances for higher throughput
- **Configurable Concurrency**: Control jobs per worker via `PUBLISHER_CONCURRENCY`
- **Independent Deployment**: Deploy publisher updates without API downtime

## Environment Variables

See [.env.example](./.env.example) for all configuration options.

Key configurations:

```bash
# Database & Redis
DATABASE_URL=postgresql://isekai:isekai@localhost:5433/isekai
REDIS_URL=redis://localhost:6379

# DeviantArt OAuth
DEVIANTART_CLIENT_ID=your_client_id
DEVIANTART_CLIENT_SECRET=your_client_secret

# Worker Configuration
PUBLISHER_CONCURRENCY=5               # Jobs processed concurrently
PUBLISHER_MAX_ATTEMPTS=7              # Max tries per post
PUBLISHER_JOB_TIMEOUT_MS=600000       # Job timeout (10 min)

# Rate Limiter
RATE_LIMITER_ENABLED=true
RATE_LIMITER_BASE_DELAY_MS=3000       # Base delay between requests
RATE_LIMITER_MAX_DELAY_MS=300000      # Max delay (5 min)

# Health Check
HEALTH_CHECK_PORT=5000
HEALTH_CHECK_ENABLED=true
```

## Development

### Prerequisites

- Node.js 20+
- pnpm 9+
- PostgreSQL 16
- Redis 7

### Local Setup

1. **Install dependencies** (from monorepo root):

   ```bash
   pnpm install
   ```

2. **Create `.env` file**:

   ```bash
   cp .env.example .env
   # Edit .env with your configuration
   ```

3. **Start dependencies** (PostgreSQL + Redis):

   ```bash
   docker-compose up postgres redis -d
   ```

4. **Run publisher in dev mode**:

   ```bash
   pnpm dev:publisher
   # Or from root: pnpm --filter isekai-publisher dev
   ```

5. **Run both services together**:
   ```bash
   pnpm dev:services  # Runs API + Publisher in parallel
   ```

### Scripts

```bash
# Development
pnpm dev              # Watch mode with hot reload

# Production
pnpm build            # Compile TypeScript
pnpm start            # Run compiled code

# Utilities
pnpm clean            # Remove dist folder
```

## Deployment

### Docker

Build and run with Docker Compose:

```bash
# Build all services
docker-compose build

# Start publisher only
docker-compose up publisher

# Start all services
docker-compose up

# Scale publisher workers
docker-compose up --scale publisher=3
```

### Standalone Docker

```bash
# Build
docker build -t isekai-publisher -f apps/isekai-publisher/Dockerfile .

# Run
docker run -d \
  --name isekai-publisher \
  -p 5000:5000 \
  -e DATABASE_URL=postgresql://... \
  -e REDIS_URL=redis://... \
  isekai-publisher
```

### Kubernetes

Deploy as a separate service:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: isekai-publisher
spec:
  replicas: 2 # Scale based on queue depth
  selector:
    matchLabels:
      app: isekai-publisher
  template:
    metadata:
      labels:
        app: isekai-publisher
    spec:
      terminationGracePeriodSeconds: 135 # Above the shutdown limit
      containers:
        - name: publisher
          image: isekai-publisher:latest
          ports:
            - containerPort: 5000
          env:
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: isekai-secrets
                  key: database-url
          livenessProbe:
            httpGet:
              path: /health
              port: 5000
            initialDelaySeconds: 30
            periodSeconds: 30
          readinessProbe:
            httpGet:
              path: /ready
              port: 5000
            initialDelaySeconds: 10
            periodSeconds: 10
---
apiVersion: v1
kind: Service
metadata:
  name: isekai-publisher
spec:
  selector:
    app: isekai-publisher
  ports:
    - port: 5000
      targetPort: 5000
```

## Monitoring

### Health Checks

**Liveness Probe** - Is the process running?

```bash
curl http://localhost:5000/health
```

Response:

```json
{
  "status": "healthy",
  "service": "isekai-publisher",
  "uptime": 3600,
  "timestamp": "2025-12-09T00:00:00.000Z"
}
```

**Readiness Probe** - Can it process jobs?

```bash
curl http://localhost:5000/ready
```

Response:

```json
{
  "status": "ready",
  "service": "isekai-publisher",
  "checks": { "database": true, "redis": true, "workers": true },
  "timestamp": "2025-12-09T00:00:00.000Z"
}
```

### Metrics

**Prometheus Endpoint**:

```bash
curl http://localhost:5000/metrics
```

Response:

```
# HELP publisher_active_jobs Number of jobs currently being processed
# TYPE publisher_active_jobs gauge
publisher_active_jobs 2

# HELP publisher_uptime_seconds Uptime of the publisher service in seconds
# TYPE publisher_uptime_seconds counter
publisher_uptime_seconds 3600
```

### Logs

Structured JSON logs with correlation IDs:

```json
{
  "timestamp": "2025-12-09T00:00:00.000Z",
  "level": "info",
  "message": "Starting deviation publish job",
  "correlationId": "job-abc123",
  "jobId": "abc123",
  "deviationId": "dev-456",
  "userId": "user-789",
  "attemptNumber": 1,
  "maxAttempts": 7,
  "uploadMode": "single"
}
```

## Error Handling

### Error Categories

1. **RATE_LIMIT (429)**: Delays only this post, uses no attempt
2. **AUTH_ERROR (401)**: Token refresh, then retry
3. **NETWORK_ERROR**: 6 tries over about 38 minutes
4. **VALIDATION_ERROR (400)**: No retry, mark as failed
5. **SERVER_ERROR (5xx)**: 6 tries over about 38 minutes
6. **TOKEN_EXPIRED**: Auto-refresh token
7. **QUOTA_EXCEEDED**: Long delay
8. **UNKNOWN**: Conservative retry strategy

### Retry Strategy

- **Max Attempts**: 7 (configurable), or fewer by category. Values below 6 shorten the wait for an outage
- **Counting**: On the post, before each try, so a worker that dies uses one up too
- **Backoff**: By category, with jitter (`src/lib/publish-retry.ts`)
- **Rate Limiter**: Respects Retry-After headers

## Architecture Decisions

### Why Separate from API?

1. **Fault Isolation**: Publisher crashes don't take down API
2. **Resource Management**: Dedicated CPU/memory per service
3. **Independent Scaling**: Scale publisher based on queue depth
4. **Zero-Downtime Deploys**: Deploy each service independently
5. **Simplified Debugging**: Isolated logs and metrics

### Communication Pattern

- **Async via Redis Queue**: No direct HTTP calls between services
- **Shared PostgreSQL**: Single source of truth for deviation state
- **Event-Driven**: API enqueues jobs, publisher processes them
- **Durable**: Jobs survive restarts via Redis persistence

### Graceful Shutdown

Every service stops in one way, `handleShutdown` in `packages/shared/src/service/shutdown.ts`:

1. On `SIGTERM` or `SIGINT` it takes no new work and lets the running work finish. The API answers the requests it already has, uploads included.
2. Then it closes the queues, Redis and Postgres, and exits with 0.
3. At the limit, or at a second signal, it gives up what still runs and exits with 1. The limit is 60 seconds for the API and the media worker and 120 for the publisher. `SHUTDOWN_LIMIT_SECONDS` changes it.

`stop_grace_period` in the compose files must be at least 10 seconds longer than the limit. Otherwise Docker kills the process first.

**A post that is given up** (`packages/shared/src/publisher/held-posts.ts`) loses its lock first, so no publish call can start any more. Its job goes back to the queue and runs again after 10 seconds.

- If a publish call was running, its file stays `started`. DeviantArt may have published it, so the next worker looks for it in the gallery and never simply sends it again.
- If nothing was sent, the try is not counted.

## Troubleshooting

### Publisher Not Processing Jobs

1. Check readiness, which names what is missing: `curl http://localhost:5000/ready`
2. Check Redis connection: `redis-cli ping`
3. Check logs: `docker logs isekai-publisher`
4. Verify queue has jobs: Redis CLI `LLEN bull:deviation-publisher:wait`

### High Failure Rate

1. Check metrics: `curl http://localhost:5000/metrics`
2. Review error logs for patterns
3. Check rate limits (Redis keys: `rate_limit:*`)
4. Verify DeviantArt API credentials

### Slow Processing

1. Increase concurrency: `PUBLISHER_CONCURRENCY=10`
2. Scale horizontally: Add more publisher instances
3. Check rate limiter delays (Redis keys: `rate_limit:*`)
4. Review DeviantArt rate limits

## Related Services

- **isekai-backend**: API server that enqueues publishing jobs
- **isekai-frontend**: Frontend application for users

## License

UNLICENSED
