# 003. Rate Limits Delay the Post

**Status:** Accepted. Replaces the circuit breaker of 2025-12-21, which was removed on 2027-01-01.

---

## Context

DeviantArt limits requests per OAuth token and answers `429`, sometimes with `Retry-After`. Posts of one account share its limit; other accounts are not affected.

The first version stopped an account with a circuit breaker after three 429s. In practice it caused the failures it was meant to prevent:

- It replaced the 429 with its own error, so `Retry-After` was lost and the error counted as a failed try.
- Its half-open state could only end with a success or another 429. Any other error blocked the account until the publisher restarted.
- The rate limiter already ran first and kept the same information in Redis.

---

## Decision

The adaptive rate limiter alone decides when an account may send its next request. When it refuses, or DeviantArt answers 429:

1. The publisher core releases the post's lock and throws `PublishDeferredError` with the wait: `Retry-After`, or the adaptive delay when there is none.
2. The worker moves that one job to BullMQ's delayed set and throws `DelayedError`.

This uses no attempt and holds up no other account. The post stays `scheduled` and says that DeviantArt is limiting the account.

---

## Consequences

- A post waits for as long as DeviantArt keeps limiting its account. It never fails because of a rate limit.
- Recovery jobs must leave waiting and delayed jobs alone.
- Posts of one account wake up together and only one may go, so each deferral spreads them over a longer time, up to a minute.

---

## Related Documentation

- `.context/architecture/patterns.md` - Rate limiter and recovery
- `.context/errors.md` - Retry strategies
