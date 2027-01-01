# Subscriber automations

An automation whose audience is subscriber tiers prepares private copies in DeviantArt Sta.sh. The
Isekai Chrome extension (the "browser helper") picks the tiers and submits them on the website.

## Lifecycle

- The exact primary tier name and any additional ones form the audience, not a tier hierarchy.
- Every job is first checked by the helper: account, image and tier set, without saving. Only after
  that check passes is the job that submits queued, while the automation is still on. There is no
  practice mode to configure; the migration switched automations that were still in one off.
- Sta.sh preparation leaves the post Ready with `stashedAt` and `stashItemId`.
- An edit after that marks the private copy outdated and resets its check. The publisher
  overwrites the same item about two minutes after the last edit.
- Posts with a file that is or may be live are never offered.
- A completion needs the exact tier set and the helper's evidence that the item left Sta.sh. The
  app says "sent to subscribers"; nothing confirms that the tier has it.
- A failed or unclear job shows on Failed with its reason and does not stop the next image.
  `POST /api/posts/:id/retry-subscriber` tries it again.

Runs and their reasons are in History. The server saves when the helper last asked
(`users.helper_last_seen_at`), and the app warns when jobs wait and it is silent. A paused account
gives the helper no subscriber jobs; sales go on.

## Helper API

`/api/subscription-queue` (list, `/next`, `/:id/heartbeat`, `/:id/complete`, `/:id/fail`) takes the
upload key of the account, or the session. Its formats are what the installed extension uses, so
change them only together with it. Multi-tier jobs need the `subscription_multi_tier_v1` client
capability. There is no `/fill` or `/:id/retry`: use Run now and `retry-subscriber`.

## Account health

API and publisher share a version-guarded OAuth refresh lease. A confirmed invalid refresh token
asks for a reconnect; network and application-credential errors are kept apart. While an account
needs a reconnect, automations skip their times and posts wait.
