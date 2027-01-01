# API Endpoints Reference

**Purpose:** Complete reference for all REST API endpoints in Isekai Core
**Last Updated:** 2026-01-05 (v0.1.0-alpha.5)

---

## Overview

**Base URL:** `http://localhost:4000/api` (development)

**Authentication:** Most endpoints require session authentication (cookie-based) or API key (for ComfyUI integration).

**Response Format:** All endpoints return JSON with consistent structure:

**Success:**

```json
{
  "data": {
    /* response data */
  }
}
```

**Error:**

```json
{
  "error": "Error message",
  "code": "ERROR_CODE",
  "details": {
    /* optional error context */
  }
}
```

---

## Route Groups

| Group          | Base Path                        | Auth            | Description                  |
| -------------- | -------------------------------- | --------------- | ---------------------------- |
| Health         | `/api/health`, `/api/ready`      | Public          | Liveness and readiness       |
| Auth           | `/api/auth`                      | Public          | OAuth login, logout          |
| Config         | `/api/config`                    | Public          | Instance configuration       |
| Deviations     | `/api/deviations`                | Session         | Deviation CRUD, scheduling   |
| Uploads        | `/api/uploads`                   | Session         | File upload (presigned URLs) |
| DeviantArt     | `/api/deviantart`                | Session         | DeviantArt API proxy         |
| Browse         | `/api/browse`                    | Session         | Browse DeviantArt content    |
| Galleries      | `/api/galleries`                 | Session         | Gallery/folder management    |
| Templates      | `/api/templates`                 | Session         | Metadata templates           |
| Cache          | `/api/cache`                     | Session         | Cache management             |
| API Keys       | `/api/api-keys`                  | Session         | API key management           |
| Agent Keys     | `/api/agent-keys`                | Session         | Keys for MCP agents          |
| MCP            | `/mcp`                           | Agent Key       | Tools for agents             |
| Agent Requests | `/api/agent-requests`            | Session         | What agents ask people for   |
| Review         | `/api/review`                    | Session         | Review management            |
| Price Presets  | `/api/price-presets`             | Session         | Price preset management      |
| Sale Queue     | `/api/sale-queue`                | Hybrid          | Sale queue management        |
| Automations    | `/api/automations`               | Session         | Automation workflows         |
| Schedule Rules | `/api/automation-schedule-rules` | Session         | Automation schedule rules    |
| Default Values | `/api/automation-default-values` | Session         | Automation default values    |
| ComfyUI        | `/api/comfyui`                   | API Key         | ComfyUI integration          |
| Admin          | `/api/admin`                     | Session + Admin | Admin-only routes            |

---

## Health & Config

### GET /api/health

**Auth:** Public

**Description:** The API runs and answers. It looks at nothing else.

```json
{
  "status": "healthy",
  "service": "isekai-backend",
  "uptime": 3600,
  "timestamp": "2025-01-10T14:00:00.000Z"
}
```

### GET /api/ready

**Auth:** Public

**Description:** Checks Postgres and Redis, with two seconds for each. 200 if both work, otherwise 503 with the same body. The reason is only in the log.

```json
{
  "status": "ready",
  "service": "isekai-backend",
  "checks": { "database": true, "redis": true },
  "timestamp": "2025-01-10T14:00:00.000Z"
}
```

### When Redis is down

Requests that need Redis, which is every request with a session, get a 503 with `Retry-After: 10`:

```json
{
  "error": "Service Unavailable",
  "message": "Isekai cannot reach a service it needs right now. Please try again in a minute."
}
```

### GET /api/config

**Auth:** Public

**Description:** Get instance configuration (whitelabel settings).

**Response:**

```json
{
  "instanceName": "My Isekai Instance",
  "customLogo": null,
  "teamInvitesEnabled": false
}
```

---

## Authentication

### GET /api/auth/login

**Auth:** Public

**Description:** Redirect to DeviantArt OAuth login.

**Response:** `302 Redirect` to DeviantArt OAuth page.

### GET /api/auth/callback

**Auth:** Public (OAuth callback)

**Description:** OAuth callback handler. Sets session cookie and redirects to frontend.

**Query Params:**

- `code`: OAuth authorization code
- `state`: CSRF token

**Response:** `302 Redirect` to frontend dashboard.

### GET /api/auth/logout

**Auth:** Session

**Description:** Destroy session and logout.

**Response:**

```json
{
  "message": "Logged out successfully"
}
```

### GET /api/auth/me

**Auth:** Session

**Description:** Get current user info.

**Response:**

```json
{
  "user": {
    "id": "user-uuid",
    "deviantartId": "123456",
    "deviantartUsername": "artist",
    "email": "artist@example.com",
    "avatarUrl": "https://a.deviantart.net/avatars/...",
    "timezone": "America/Los_Angeles",
    "createdAt": "2025-01-01T00:00:00Z"
  }
}
```

---

## Deviations

### GET /api/deviations

**Auth:** Session

**Description:** List user's deviations with pagination.

**Query Params:**

- `status`: Filter by status, or by several separated by commas (optional). `failed` alone is
  ordered by when it failed, everything else by creation, newest first
- `page`: Page number (default: 1)
- `limit`: Items per page (default: 20, max: 100)

**Response:**

```json
{
  "deviations": [
    {
      "id": "deviation-uuid",
      "title": "My Artwork",
      "description": "...",
      "status": "published",
      "deviationUrl": "https://www.deviantart.com/...",
      "files": [
        /* DeviationFile[] */
      ],
      "createdAt": "2025-01-10T14:00:00Z"
    }
  ],
  "total": 42
}
```

### GET /api/deviations/:id

**Auth:** Session

**Description:** Get single deviation with files.

**Response:** Single deviation object.

### POST /api/deviations

**Auth:** Session

**Description:** Create new deviation.

**Body:**

```json
{
  "title": "My Artwork",
  "description": "Created with digital painting",
  "tags": ["digital art", "fantasy"],
  "uploadMode": "single"
}
```

**Response:** Created deviation object.

### PATCH /api/deviations/:id

**Auth:** Session

**Description:** Update deviation metadata.

**Body:** Partial deviation object. `scheduledAt` is refused with `400`; send the date to
`/schedule`, or to `/reschedule` if the deviation is already scheduled.

Changing what was sent to Sta.sh (title, description, maturity and similar) marks that copy as
outdated. The same Sta.sh item is overwritten before it is used again, and dry runs for
subscribers start over. `409` while the publisher or the browser works with the post.

**Response:** Updated deviation object.

### DELETE /api/deviations/:id

**Auth:** Session

**Description:** Delete deviation and associated files.

**Query Params:** `mayBeLive=true` if the artist was warned that the deviation may already be live
and that its original may be the only copy. Without it such a deviation is refused.

**Response:** `204 No Content`. `409` if it may be live and the parameter is missing, if it is being
published right now, or if it changed meanwhile. The images are deleted afterwards by the publisher
(see Storage Deletions in `workers/background-jobs.md`).

### PATCH /api/deviations/:id/files/reorder

**Auth:** Session

**Body:** `{ "fileIds": ["file-2", "file-1"] }`

Files that are left out follow behind the listed ones. `400` if an id is listed twice or is not a
file of this deviation, `409` while it is being published.

### POST /api/deviations/:id/return-to-draft

**Auth:** Session

**Description:** Move a `failed` deviation back to drafts, where automations can pick it up again.

**Response:** Updated deviation with `status: "draft"`. `400` if it is not failed, `409` if it is or
may be live.

### POST /api/deviations/:id/schedule

**Auth:** Session

**Rate Limit:** Tier-based

**Description:** Schedule deviation for publishing.

**Body:**

```json
{
  "scheduledAt": "2025-01-15T14:00:00Z"
}
```

**Validation:**

- Must be at least 1 hour in future
- Max 365 days in future

**Response:** Updated deviation with `status: "scheduled"`.

### POST /api/deviations/:id/reschedule

**Auth:** Session

**Rate Limit:** Tier-based

**Description:** Move a scheduled deviation to another date. Same body and validation as
`/schedule`.

**Response:** Updated deviation. `400` if it is not scheduled, `409` if it is being published.

### POST /api/deviations/:id/publish-now

**Auth:** Session

**Rate Limit:** Tier-based

**Description:** Publish deviation immediately.

**Response:** Deviation with `status: "publishing"`, dated now.

### POST /api/deviations/:id/cancel

**Auth:** Session

**Description:** Cancel scheduled deviation.

**Response:** Deviation moved back to `draft` status. `409` if it is being published. A deviation
that may already be live becomes `failed` instead.

### Deviations that may already be live

If DeviantArt does not confirm a publish call, the file's `publishState` is `started` or
`unknown`, and every deviation response has `mayBeLive: true`. Scheduling, rescheduling and
publishing then answer `409`, also in the batch routes, and automations skip it. The publisher
looks in the gallery for about 15 minutes. If it finds nothing certain, the deviation becomes
`failed` and waits for one of these two answers.

### POST /api/deviations/:id/confirm-live

**Auth:** Session

**Rate Limit:** Tier-based

**Description:** "It is live." Saves the link and sends nothing.

**Body:** `fileId` is only required if several files are `started` or `unknown`.

```json
{
  "url": "https://www.deviantart.com/name/art/title-123",
  "fileId": "file-uuid"
}
```

**Response:** Updated deviation: `published` once all its files are live, otherwise `failed`, with
`mayBeLive: true` if another file still needs an answer.

### POST /api/deviations/:id/publish-again

**Auth:** Session

**Rate Limit:** Tier-based

**Description:** "Publish again." Uploads the file again and publishes the deviation now, without
the files that are already live.

**Body:** `{}`, or `{ "fileId": "file-uuid" }` as above.

**Response:** Updated deviation with `status: "publishing"`, or `failed` with `mayBeLive: true` if
another file still needs an answer.

**Errors of both:** `400` for a bad link or a missing `fileId`, `404` for an unknown deviation or
file, `409` if nothing waits for an answer, it is still being checked, it was just answered, or
the link belongs to another deviation.

### POST /api/deviations/batch-\*

**Auth:** Session

**Rate Limit:** Tier-based

**Description:** `batch-schedule`, `batch-reschedule`, `batch-publish-now`, `batch-cancel`,
`batch-return-to-draft` and `batch-delete` (drafts and failed deviations, except ones that may be
live). One refused deviation does not stop the others.

**Body:** `deviationIds`, plus `scheduledAt` for `batch-schedule` and `batch-reschedule`.

**Response:** `200`, even if every deviation was refused. Only an invalid body gets a `400`.

```json
{
  "deviations": [
    /* the updated deviations */
  ],
  "errors": [{ "id": "deviation-uuid", "error": "Deviation not found" }],
  "summary": { "total": 2, "succeeded": 1, "failed": 1 }
}
```

`errors` is left out when there are none. Repeated ids count once. `batch-delete` returns
`success: true` and `deletedCount` instead of `deviations`.

---

## Uploads

### POST /api/uploads/presigned

**Auth:** Session

**Description:** Get presigned URL for uploading file to storage (R2/S3/MinIO).

**Body:**

```json
{
  "filename": "artwork.png",
  "contentType": "image/png",
  "fileSize": 2048576
}
```

**Response:**

```json
{
  "uploadUrl": "https://r2.example.com/presigned?...",
  "fileId": "file-uuid",
  "storageKey": "deviations/user-uuid/artwork---id.png"
}
```

**Client Flow:**

1. Call `/api/uploads/presigned`
2. Upload file to `uploadUrl` with PUT request
3. Call `/api/uploads/complete`. An upload that is not completed within 24 hours is deleted.

### POST /api/uploads/complete

**Auth:** Session

**Description:** Attach an uploaded file to a deviation, after its other files. A repeated request
for the same file succeeds without adding it again.

**Body:**

```json
{
  "fileId": "file-uuid",
  "deviationId": "deviation-uuid",
  "storageKey": "deviations/user-uuid/artwork---id.png",
  "originalFilename": "artwork.png",
  "mimeType": "image/png",
  "fileSize": 2048576,
  "width": 1920,
  "height": 1080,
  "duration": null
}
```

**Response:** `{ "success": true }`

| Status | Meaning                                                                                                                                                    |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | Missing or invalid field, type or size not allowed, 100 files reached, or published                                                                        |
| `403`  | The key is not an upload of this user                                                                                                                      |
| `404`  | Deviation not found                                                                                                                                        |
| `409`  | The file is not in storage, has another size or type, or was used or expired: upload it again. Also while the deviation is being published or in the trash |
| `503`  | Storage does not answer: call `complete` again, without a new upload                                                                                       |

### DELETE /api/uploads/:fileId

**Auth:** Session

**Description:** Delete a file. Its objects are deleted afterwards by the publisher.

**Response:** `204 No Content`. `409` if the file may already be live, or while its deviation is
being published.

### POST /api/uploads/batch-delete

**Auth:** Session

**Body:** `{ "fileIds": ["file-uuid"] }`

**Response:** `{ "success": true, "deletedCount": 1 }`. If one file cannot be deleted, none is.

---

## DeviantArt Proxy

### GET /api/deviantart/whoami

**Auth:** Session

**Description:** Get current DeviantArt user info (whoami endpoint).

**Response:**

```json
{
  "username": "artist",
  "userid": "123456",
  "usericon": "https://a.deviantart.net/avatars/...",
  "type": "regular"
}
```

### GET /api/deviantart/folders

**Auth:** Session

**Description:** List user's galleries/folders.

**Response:**

```json
{
  "folders": [
    {
      "folderid": "abc123",
      "name": "Featured",
      "size": 42,
      "parent": null
    }
  ]
}
```

---

## Browse

**See `.context/features/browse.md` for detailed browse documentation.**

### GET /api/browse/:mode

**Auth:** Session

**Description:** Browse DeviantArt content by mode.

**Modes:** `home`, `daily`, `following`, `tags`, `topic`, `user-gallery`

**Query Params:**

- `offset`: Pagination offset (default: 0)
- `limit`: Items per page (default: 24, max: 50)
- `tag`: Tag name (for `tags` mode)
- `topic`: Topic canonical name (for `topic` mode)
- `username`: Username (for `user-gallery` mode)
- `date`: Date in YYYY-MM-DD format (for `daily` mode)
- `mature_content`: Include mature content (default: false)

**Response:**

```json
{
  "deviations": [
    /* BrowseDeviation[] */
  ],
  "hasMore": true,
  "nextOffset": 24,
  "estimatedTotal": 500
}
```

### GET /api/browse/tags/search

**Auth:** Session

**Description:** Tag autocomplete.

**Query Params:**

- `tag_name`: Search query (min 2 characters)

**Response:**

```json
{
  "tags": ["fantasy", "fantasy art", "fantasy character"]
}
```

### GET /api/browse/topics/list

**Auth:** Session

**Description:** List all topics with sample deviations.

**Response:**

```json
{
  "topics": [
    {
      "name": "Digital Art",
      "canonicalName": "digitalart",
      "exampleDeviations": [
        /* up to 4 deviations */
      ]
    }
  ],
  "hasMore": false
}
```

### GET /api/browse/deviation/:deviationId

**Auth:** Session

**Description:** Get full deviation details.

**Response:** Full deviation object with metadata, stats, download URL.

---

## Galleries

### GET /api/galleries

**Auth:** Session

**Description:** List user's galleries/folders (cached).

**Response:**

```json
{
  "folders": [
    {
      "folderid": "abc123",
      "name": "Featured",
      "size": 42,
      "parent": null
    }
  ]
}
```

---

## Templates

### GET /api/templates

**Auth:** Session

**Description:** List user's templates.

**Query Params:**

- `type`: Filter by type (optional): `tag`, `description`, `comment`

**Response:**

```json
{
  "templates": [
    {
      "id": "template-uuid",
      "name": "Fantasy Tags",
      "type": "tag",
      "content": {
        "tags": ["fantasy", "digital art", "character design"]
      }
    }
  ]
}
```

### POST /api/templates

**Auth:** Session

**Description:** Create template.

**Body:**

```json
{
  "name": "Fantasy Tags",
  "type": "tag",
  "content": {
    "tags": ["fantasy", "digital art"]
  }
}
```

### PATCH /api/templates/:id

**Auth:** Session

**Description:** Update template.

### DELETE /api/templates/:id

**Auth:** Session

**Description:** Delete template.

---

## Cache Management

### DELETE /api/cache/galleries

**Auth:** Session

**Description:** Clear gallery cache for current user.

**Response:**

```json
{
  "message": "Gallery cache cleared"
}
```

### DELETE /api/cache/browse

**Auth:** Session

**Description:** Clear browse cache for current user.

---

## API Keys

### GET /api/api-keys

**Auth:** Session

**Description:** List user's API keys (shows only prefix, not full key).

**Response:**

```json
{
  "apiKeys": [
    {
      "id": "key-uuid",
      "name": "ComfyUI Integration",
      "keyPrefix": "isk_live_",
      "lastUsed": "2025-01-10T14:00:00Z",
      "createdAt": "2025-01-01T00:00:00Z"
    }
  ]
}
```

### POST /api/api-keys

**Auth:** Session

**Description:** Create API key.

**Body:**

```json
{
  "name": "ComfyUI Integration"
}
```

**Response:**

```json
{
  "apiKey": {
    "id": "key-uuid",
    "name": "ComfyUI Integration",
    "key": "isk_live_abc123def456...", // ONLY shown once
    "keyPrefix": "isk_live_"
  }
}
```

**⚠️ IMPORTANT:** Full key is only returned once. Store securely.

### DELETE /api/api-keys/:id

**Auth:** Session

**Description:** Revoke API key.

---

## Agent Keys

Keys for MCP agents. They are separate from API keys: neither kind works in place of the other. Errors
are `{ error, message }`; `404` also means that the key is someone else's.

A key is `{ id, name, keyPrefix, creator, permissions, callsPerMinute, postsPerDay, postsUsedToday,
publishNeedsApproval, state, createdAt, expiresAt, lastUsedAt, revokedAt, accounts }`. `state` is
`active`, `expired` or `revoked`. An account is `{ id, username, avatarUrl, optedOutAt }`; with an
`optedOutAt` the artist left the key and it no longer covers them.

| Endpoint                                 | What it does                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /api/agent-keys`                    | `{ keys }`: the user's own keys, or all on the instance for an admin                                 |
| `GET /api/agent-keys/accounts`           | `{ accounts }` a new key can cover: all for an admin, otherwise the user's own                       |
| `GET /api/agent-keys/covering`           | `{ keys }` of other people that cover the user's account, without `keyPrefix`, usage and `accounts`  |
| `POST /api/agent-keys`                   | Create. `201` with the key object and `key`, which is never shown again                              |
| `PATCH /api/agent-keys/:id`              | Change any of the settings below. A later `expiresAt` revives an expired key. `409` if it is revoked |
| `DELETE /api/agent-keys/:id`             | Revoke at once and cancel its waiting requests. It stays listed with its activity                    |
| `DELETE /api/agent-keys/:id/accounts/me` | Take the user's own account out of someone else's key. It cannot be added to that key again          |
| `GET /api/agent-keys/:id/activity`       | `{ activity, nextCursor }`, newest first. Query: `cursor`, `limit` (1 to 100, default 50)            |

**Body** of `POST` (`name` and `accountIds` required) and `PATCH`:

```json
{
  "name": "Claude Code",
  "accountIds": ["user-uuid"],
  "permissions": ["edit", "schedule", "publish", "automations"],
  "callsPerMinute": 120,
  "postsPerDay": 50,
  "publishNeedsApproval": true,
  "expiresAt": "2027-04-01T00:00:00+07:00"
}
```

Reading is always allowed, so it is not in `permissions`, which is empty by default. A key is valid for
90 days by default and a year at most. Both limits go from 1 to 1000. Only an admin can cover other
accounts or set `publishNeedsApproval` to `false` (`403`). `accountIds` in a `PATCH` is the whole new
list, without accounts that opted out (`409`).

An activity row is `{ id, tool, result, message, createdAt, finishedAt, accounts: [{ id, username,
avatarUrl, postIds, refusedPostIds }] }`. `result` is `running`, `done`, `partial`, `refused` or
`failed`. A covered artist sees only calls that touched their account and only their part of them;
`result` and `message` are `null` if the call also touched others.

---

## MCP

`POST /mcp` with `Authorization: Bearer <agent key>`. Streamable HTTP in the 2026-07-28 protocol, without
sessions; clients that start with the 2025 handshake work too. Answers that are not MCP: `401` for a key
that does not work, `403` for an unknown host or Origin (see `MCP_ALLOWED_HOSTS`), `429` after 30 wrong keys,
`405` for `GET` and `DELETE`, `413` above 1 MB.

| Tool               | What it gives                                                                        |
| ------------------ | ------------------------------------------------------------------------------------ |
| `list_accounts`    | Covered accounts with connection and posts by status, and what the key may do        |
| `get_overview`     | Failures, posts that may be live, accounts to reconnect, queues, next posts and runs |
| `search_posts`     | Short rows by account, status, curation, text, tag, folder and date                  |
| `get_post`         | One post in full with its error, files and queues                                    |
| `view_image`       | One file as a JPEG of at most 1024 pixels and 600 KB                                 |
| `list_folders`     | Gallery folders of one account, from DeviantArt                                      |
| `list_automations` | Automations with rules, next and last run                                            |
| `list_queue`       | Sale or subscription queue                                                           |
| `list_presets`     | Tag, description and price presets                                                   |

These change something. Each needs its permission on the key:

| Tool                  | Permission    | What it does                                                                            |
| --------------------- | ------------- | --------------------------------------------------------------------------------------- |
| `start_upload`        | `edit`        | Gives a link for each file of a new draft, valid for 30 minutes                         |
| `finish_upload`       | `edit`        | Checks the files and makes the draft                                                    |
| `update_posts`        | `edit`        | Changes text, tags, folders and flags of posts that are not published                   |
| `review_posts`        | `edit`        | Approves images in review, or moves them to the trash                                   |
| `organize_drafts`     | `edit`        | Keeps drafts, moves them to the trash or restores them                                  |
| `schedule_posts`      | `schedule`    | Schedules or moves posts, one by one or spread over a range, at least 1 hour ahead      |
| `unschedule_posts`    | `schedule`    | Makes scheduled posts drafts again                                                      |
| `queue_sales`         | `schedule`    | Puts published posts up for sale with a price preset                                    |
| `request_publish_now` | `publish`     | Asks a person to publish posts now. See [Agent Requests](#agent-requests)               |
| `get_request`         |               | What became of such a request                                                           |
| `update_automation`   | `automations` | Turns an automation on or off, or replaces its schedule. First run 1 hour later or more |

Tools for several posts take up to 50 and answer `{ done, refused, results }`, with a result or the reason
of the refusal for each post. The tools with a `request_id` act once for each id. No tool deletes anything
for good, sends a post again that may be live, or changes members, keys, settings or DeviantArt tokens.

A result is one line of JSON, with `server_timezone`. Times have a UTC offset in server time. Lists take
`limit` (1 to 50, default 25) and `cursor`, and give `next_cursor` if there is more. A refusal is a result
with `isError` and a text that says what to do.

---

## Agent Requests

Posts that agents want to publish now (`request_publish_now`). Only the account that the posts belong to
can see and answer a request, and only with a session: no API key or agent key works here.

| Endpoint                               | What it does                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET /api/agent-requests`              | `{ items, next }`: waiting first, then the newest. Query: `state`, `cursor`, `limit` |
| `GET /api/agent-requests/count`        | `{ waiting }`, for the navigation                                                    |
| `POST /api/agent-requests/:id/approve` | Publish all its posts now. Gives the request                                         |
| `POST /api/agent-requests/:id/refuse`  | Refuse it. Gives the request                                                         |

A request is `{ id, agentName, posts, state, createdAt, expiresAt, decidedBy, text }`. `state` is
`waiting`, `done` (approved and handed to the publisher; each post has its own state), `refused`,
`expired` (after 24 hours) or `cancelled`. `text` says why a request ended or cannot be approved.

Approving publishes exactly what the agent asked for. If the text, settings, files or schedule of one
of its posts changed since, nothing is published, the request is cancelled and the agent has to ask
again. `409`: changed, answered, cancelled or expired. `429`: the key has used up its posts of the day,
and the request keeps waiting.

---

## Review Management

### GET /api/review

**Auth:** Session

**Description:** List deviations in review status.

### POST /api/review/:id/approve

**Auth:** Session

**Description:** Approve deviation (move to draft).

### POST /api/review/:id/reject

**Auth:** Session

**Description:** Reject deviation (delete). `POST /api/review/batch-reject` takes `deviationIds` and
rejects all of them or none.

---

## Team

### GET /api/admin/team

**Auth:** Admin

**Description:** List team members. `mayBeLiveCount` is the number of deviations of a member that may
already be live, which the admin must be warned about before removing that member.

### DELETE /api/admin/team/:id

**Auth:** Admin

**Description:** Remove a member with all data, sessions, API keys, agent keys and jobs of the account, in
one transaction. The images are deleted afterwards by the publisher.

**Query Params:** `mayBeLive=true` if the admin was warned about those deviations.

**Response:** `{ "success": true, "message": "...", "cleanup": { "jobsCancelled": 0, "filesQueued": 0, "cacheKeysDeleted": 0 } }`.
`409` while a deviation is being published, or if some may be live and the parameter is missing. The
`message` says which.

---

## Price Presets

### GET /api/price-presets

**Auth:** Session

**Description:** List price presets.

**Response:**

```json
{
  "presets": [
    {
      "id": "preset-uuid",
      "name": "Standard $50",
      "price": 5000,
      "minPrice": null,
      "maxPrice": null,
      "currency": "USD",
      "isDefault": true
    }
  ]
}
```

### POST /api/price-presets

**Auth:** Session

**Description:** Create price preset.

**Body:**

```json
{
  "name": "Variable $30-100",
  "price": 5000,
  "minPrice": 3000,
  "maxPrice": 10000,
  "currency": "USD",
  "isDefault": false
}
```

### PATCH /api/price-presets/:id

**Auth:** Session

**Description:** Update price preset.

### DELETE /api/price-presets/:id

**Auth:** Session

**Description:** Delete price preset.

---

## Sale Queue

**See `.context/features/sales-queue.md` for detailed documentation.**

### GET /api/sale-queue

**Auth:** Hybrid (Session or API Key)

**Description:** List sale queue items.

**Query Params:**

- `status`: Filter by status (optional)
- `page`: Page number (default: 1)
- `limit`: Items per page (default: 50, max: 100)

### POST /api/sale-queue

**Auth:** Hybrid

**Description:** Add deviations to sale queue (batch up to 50).

**Body:**

```json
{
  "deviationIds": ["deviation-uuid-1", "deviation-uuid-2"],
  "pricePresetId": "preset-uuid"
}
```

### PATCH /api/sale-queue/:id

**Auth:** Hybrid

**Description:** Update queue item status.

### DELETE /api/sale-queue/:id

**Auth:** Hybrid

**Description:** Remove from queue.

---

## Automations

**See `.context/features/automation.md` for detailed documentation.**

### GET /api/automations

**Auth:** Session

**Description:** List user's automation workflows.

**Response:**

```json
{
  "automations": [
    {
      "id": "automation-uuid",
      "name": "Daily Posts",
      "enabled": true,
      "draftSelectionMethod": "random",
      "jitterMinSeconds": 0,
      "jitterMaxSeconds": 300,
      "scheduleRules": [
        /* AutomationScheduleRule[] */
      ],
      "_count": {
        "scheduleRules": 2,
        "defaultValues": 3
      }
    }
  ]
}
```

### GET /api/automations/upcoming

**Description:** The coming runs of all enabled automations, in order. `ready` is how many of the
`posts` have a draft after the earlier runs have taken theirs. Empty while DeviantArt has to be
reconnected.

**Query Parameters:** `limit` (default 10)

**Response:**

```json
{
  "runs": [
    {
      "automationId": "uuid",
      "ruleId": "uuid",
      "runAt": "2027-01-01T04:00:00.000Z",
      "posts": 5,
      "ready": 5
    }
  ]
}
```

### GET /api/automations/:id

**Auth:** Session

**Description:** Get single automation with full details (rules, default values, logs).

### POST /api/automations

**Auth:** Session

**Description:** Create automation workflow.

**Body:**

```json
{
  "name": "Daily Posts",
  "draftSelectionMethod": "random",
  "jitterMinSeconds": 0,
  "jitterMaxSeconds": 300,
  "autoAddToSaleQueue": false
}
```

### PATCH /api/automations/:id

**Auth:** Session

**Description:** Update automation config.

### DELETE /api/automations/:id

**Auth:** Session

**Description:** Delete automation (cascades rules, defaults, logs).

### POST /api/automations/:id/toggle

**Auth:** Session

**Description:** Toggle automation enabled state.

### PATCH /api/automations/reorder

**Auth:** Session

**Description:** Reorder automations (update sortOrder).

**Body:**

```json
{
  "automationIds": ["uuid-1", "uuid-2", "uuid-3"]
}
```

### GET /api/automations/:id/logs

**Auth:** Session

**Description:** Get execution logs (paginated).

**Query Params:**

- `page`: Page number (default: 1)
- `limit`: Items per page (default: 20)

---

## Automation Schedule Rules

### GET /api/automation-schedule-rules

**Auth:** Session

**Description:** List rules for automation.

**Query Params:**

- `automationId`: Automation ID (required)

### POST /api/automation-schedule-rules

**Auth:** Session

**Description:** Create schedule rule.

**Body (Fixed Time):**

```json
{
  "automationId": "automation-uuid",
  "type": "fixed_time",
  "timeOfDay": "14:00",
  "daysOfWeek": ["monday", "wednesday", "friday"],
  "priority": 1
}
```

**Body (Fixed Interval):**

```json
{
  "automationId": "automation-uuid",
  "type": "fixed_interval",
  "intervalMinutes": 240,
  "deviationsPerInterval": 2,
  "priority": 1
}
```

**Body (Daily Quota):**

```json
{
  "automationId": "automation-uuid",
  "type": "daily_quota",
  "dailyQuota": 5,
  "priority": 1
}
```

### PATCH /api/automation-schedule-rules/:id

**Auth:** Session

**Description:** Update schedule rule.

### DELETE /api/automation-schedule-rules/:id

**Auth:** Session

**Description:** Delete schedule rule.

---

## Automation Default Values

### GET /api/automation-default-values

**Auth:** Session

**Description:** List default values for automation.

**Query Params:**

- `automationId`: Automation ID (required)

### POST /api/automation-default-values

**Auth:** Session

**Description:** Create default value.

**Body:**

```json
{
  "automationId": "automation-uuid",
  "fieldName": "tags",
  "value": ["digital art", "fantasy"],
  "applyIfEmpty": true
}
```

**Supported Fields:** `description`, `tags`, `isMature`, `matureLevel`, `categoryPath`, `galleryIds`, `isAiGenerated`, `noAi`, `allowComments`, `allowFreeDownload`, `addWatermark`, `displayResolution`, `stashOnly`

### PATCH /api/automation-default-values/:id

**Auth:** Session

**Description:** Update default value.

### DELETE /api/automation-default-values/:id

**Auth:** Session

**Description:** Delete default value.

---

## ComfyUI Integration

### POST /api/comfyui/deviations

**Auth:** API Key (header: `X-API-Key: isk_live_...`)

**Description:** Create deviation from ComfyUI workflow.

**Body:**

```json
{
  "title": "AI Generated Art",
  "description": "Generated with ComfyUI",
  "tags": ["ai art", "comfyui"],
  "fileUrl": "https://example.com/output.png",
  "scheduledAt": "2025-01-15T14:00:00Z"
}
```

**Response:** Created deviation object.

---

## Admin

### GET /api/admin/users

**Auth:** Session + Admin Role

**Description:** List all users (admin only).

### GET /api/admin/stats

**Auth:** Session + Admin Role

**Description:** Get instance statistics.

**Response:**

```json
{
  "users": 10,
  "deviations": 500,
  "published": 350,
  "scheduled": 50
}
```

---

## Error Codes

| Code               | HTTP | Description              |
| ------------------ | ---- | ------------------------ |
| `UNAUTHORIZED`     | 401  | Not authenticated        |
| `FORBIDDEN`        | 403  | Insufficient permissions |
| `NOT_FOUND`        | 404  | Resource not found       |
| `VALIDATION_ERROR` | 400  | Invalid request body     |
| `RATE_LIMITED`     | 429  | Too many requests        |
| `INTERNAL_ERROR`   | 500  | Server error             |

---

## Rate Limiting

**Scheduling Endpoints:**

- `/api/deviations/:id/schedule`
- `/api/deviations/:id/publish`

**Limits:** Configured via middleware (see `.context/api/headers.md`).

---

## Related Documentation

- `.context/features/automation.md` - Automation API details
- `.context/features/publishing.md` - Publishing workflow
- `.context/features/browse.md` - Browse API details
- `.context/features/sales-queue.md` - Sale queue API details
- `.context/api/headers.md` - Auth headers, CORS
- `.context/api/responses.md` - Response formats
- `.context/auth/overview.md` - OAuth flow
