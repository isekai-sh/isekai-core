# 005. The Setting Chooses the Session Store

**Status:** Accepted. Replaces the automatic fallback from Redis to PostgreSQL, which was removed on 2027-01-01.

---

## Context

The API can keep sessions in Redis or in PostgreSQL. The first version tested Redis at the start and used PostgreSQL if it did not answer, so that the app would work without Redis.

In practice this made outages worse:

- The choice was made once, at the start. If Redis was a few seconds late, the API used PostgreSQL until the next restart.
- The two stores do not share sessions. Each change logged everyone out.
- It did not help with an outage while the API was running. Requests then waited for Redis without an answer.
- The app needs Redis anyway, for the queues.

## Decision

Sessions are kept in Redis. `SESSION_STORE=postgres` keeps them in Postgres instead (`apps/isekai-backend/src/lib/session-store.ts`).

The setting alone decides. The API never switches to the other store when Redis is down, because that store does not know the sessions: everyone would be logged out, and again when Redis is back. Until Redis is back, requests with a session get a 503 (see "Without Redis" in `.context/env.md`).

An outage is handled by the connection instead: it reconnects by itself for as long as it takes, and its commands fail within two seconds, which becomes a 503 (`packages/shared/src/redis.ts`).

## Consequences

- A Redis outage logs nobody out. Until it ends, logged-in users cannot work.
- Who wants to keep working without Redis sets `SESSION_STORE=postgres`. Every request then reads its session from PostgreSQL. Changing the setting logs everyone out once.
- `REDIS_URL` is required.
