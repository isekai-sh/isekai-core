# Subscription workflows

Subscription automations prepare Core drafts in DeviantArt Sta.sh and hand off
browser-only tier selection and submission to the Isekai Chrome extension.

## Configuration and lifecycle

- Choose the subscription workflow kind and the exact primary tier name.
- Additional tier names form an exact audience, not an inherited tier hierarchy.
- New workflows default to dry run. The extension verifies the account, draft,
  and selected tier set, then stops before saving changes.
- Live automations first validate unverified items through the same dry-run
  path. Successful dry-run completion queues the corresponding live job only
  while the matching live automation remains enabled.
- Sta.sh preparation retains the local item as a draft with `stashedAt` and
  `stashItemId`. It does not count as public publishing or remove originals.
- An edit after staging marks the Sta.sh copy as outdated and resets its dry run.
  The publisher overwrites the same item about two minutes after the last edit;
  until then no browser can claim the draft.
- Drafts with a file that is or may be live on DeviantArt are never offered.
- A live completion requires the exact selected tier set and browser evidence
  that submission completed and the draft left Sta.sh.
- Unsafe browser mappings move to `needs_attention` instead of blind retries.

The Subscription Queue page supports manual fills, recent results, and retries.
Fixed-time rules accept an item count; occurrence records prevent repeated
scheduling within the same matching time window.

## API and compatibility

All `/api/subscription-queue` routes are account-scoped and protected by the
existing hybrid authentication middleware. List requests accept `page`, `limit`,
and `status`. Browser clients claim with `/next`, renew with `/:id/heartbeat`,
and report `/:id/complete` or `/:id/fail` using their client ID. Manual actions
use `/fill` and `/:id/retry`.

Multi-tier jobs require the `subscription_multi_tier_v1` client capability.
Older clients are not offered multi-tier jobs. Apply the additive schema
migrations and update Core before using the subscription-capable extension.
Existing singleton targets are preserved by the multi-tier migration.

## Account health

API and publisher processes share a version-guarded OAuth refresh lease.
Provider-confirmed invalid refresh credentials require reconnecting; transient
network failures and application-credential errors are kept distinct.
Scheduled items are preserved during reconnect incidents. The UI displays a
reconnect banner, and administrators can inspect token-free account health in
Settings. No access or refresh tokens are returned by the health endpoint.

## Validation

Tests cover concurrent token refresh, credential preservation, exact tier sets,
account-scoped job claims and completion, stale failure reports, dry-run
promotion, fixed-time occurrence claims, and UTF-8-safe Sta.sh title matching.
Live browser selectors still depend on DeviantArt's current UI; a dry run is
not a substitute for reviewing a changed provider interface.
