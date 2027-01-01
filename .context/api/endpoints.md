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

Session routes need the header `X-Isekai-Account: <user id>`, naming an account that is signed in
in this session. Without it: 400 `account_required`; any other id: 403 `account_not_signed_in`.
Answers carry `Cache-Control: no-store`. Types of requests and answers are in
`packages/shared/src/api/`.

| Group                                | Base path                                                    | Auth                                     |
| ------------------------------------ | ------------------------------------------------------------ | ---------------------------------------- |
| Health, config                       | `/api/health`, `/api/ready`, `/api/config`                   | Public                                   |
| Sign-in                              | `/api/auth`                                                  | Session, no account header               |
| Home, posts                          | `/api/home`, `/api/posts`                                    | Session                                  |
| Coming up, pause, history            | `/api/coming-up`, `/api/pause`, `/api/history`               | Session                                  |
| Automations                          | `/api/automations`                                           | Session                                  |
| Sales                                | `/api/sales`, `/api/price-presets`                           | Session                                  |
| Connections, agent keys and requests | `/api/connections`, `/api/agent-keys`, `/api/agent-requests` | Session                                  |
| Uploads, deviations                  | `/api/uploads`, `/api/deviations`                            | Session                                  |
| DeviantArt, browse, galleries        | `/api/deviantart`, `/api/browse`, `/api/galleries`           | Session                                  |
| Templates, cache, upload keys        | `/api/templates`, `/api/cache`, `/api/api-keys`              | Session                                  |
| Generation                           | `/api/generation`                                            | Session                                  |
| Helper queues                        | `/api/sale-queue`, `/api/subscription-queue`                 | Upload key or session                    |
| ComfyUI                              | `/api/comfyui`                                               | Upload key                               |
| Admin                                | `/api/admin`                                                 | Session, admin role of the named account |
| Agents                               | `/mcp`                                                       | Agent key                                |

Errors are `{ error, message, code?, fields?, accountId? }`; `message` can be shown as it is.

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

A session holds up to 10 accounts. These routes need no account header.

| Route                                                                                | Purpose                                                       |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `GET /api/auth/session`                                                              | `{ accounts }`, 401 if none                                   |
| `POST /api/auth/start` `{ intent: sign_in, add or reconnect, accountId?, returnTo }` | `{ url }` of DeviantArt; `returnTo` must be a page of the app |
| `GET /api/auth/deviantart/callback`                                                  | Finishes the login and redirects                              |
| `POST /api/auth/sign-out` `{ accountId }` or `{ all: true }`                         | `{ accounts }` left                                           |

---

## Posts

A post is a `deviations` row. `PostState` is decided in `lib/post-row.ts`: `review`, `ready`,
`scheduled`, `sending`, `waiting_helper`, `published`, `failed`, `trash`.

| Route                                                                         | Purpose                                                                                                               |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /api/posts`                                                              | `tab, q, sort, unchecked, private, upload, automation, cursor, newerThan, limit`, or `ids`. Without `tab`: all states |
| `GET /api/posts/ids`, `/counts`, `/times`                                     | All ids of a filter, totals per tab, taken times                                                                      |
| `GET /api/posts/:id`, `PATCH /api/posts/:id`                                  | One post; a save sends `version` (409 `changed`)                                                                      |
| `POST /api/posts`                                                             | `{ title, uploadId, destination: ready or review, ... }`; files follow through `/api/uploads`                         |
| `POST /api/posts/keep`, `reject`, `restore`, `edit`, `undo-keep`, `undo-edit` | Batches                                                                                                               |
| `POST /api/posts/schedule` `{ items: [{ id, at }] }`                          | Any future minute up to 365 days                                                                                      |
| `POST /api/posts/unschedule`, `publish`, `to-ready`, `remove`                 | Batches; `remove` takes `mayBeLive`                                                                                   |
| `POST /api/posts/:id/retry-subscriber`                                        | Try a failed subscriber post again                                                                                    |

A batch takes at most 100 ids and answers 200 with `{ posts, refused }`. Scheduling new posts and
publishing are limited to 600 posts per minute and account (429 `limit`). Publishing while paused
is 409 `posting_paused`.

### Posts that may already be live

A file whose publish call got no clear answer is never sent again on its own.

| Route                                                      | Purpose            |
| ---------------------------------------------------------- | ------------------ |
| `POST /api/deviations/:id/confirm-live` `{ url, fileId? }` | It is live         |
| `POST /api/deviations/:id/publish-again` `{ fileId? }`     | Publish it again   |
| `PATCH /api/deviations/:id/files/reorder`                  | Order of the files |

## Home, Coming up, Pause, History

| Route                                                               | Purpose                                                                                         |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET /api/home`                                                     | What needs the person, next 5 items, published in 24 hours; a failed part is named in `missing` |
| `GET /api/coming-up?from=YYYY-MM-DD&days=1..31`                     | Scheduled posts and planned runs by server day                                                  |
| `GET /api/pause`, `PUT /api/pause` `{ until }`, `DELETE /api/pause` | Preview, pause, resume                                                                          |
| `GET /api/history`, `GET /api/history/:id`                          | Automation runs                                                                                 |
| `GET /api/connections`                                              | Upload address, browser helper state, last image received                                       |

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
that does not work, `403` for an unknown host or Origin (see `MCP_ALLOWED_HOSTS` and `docs/mcp.md`), `429` after 30 wrong keys,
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
| `start_upload`        | `edit`        | Gives a link for each file of a new post, valid for 30 minutes                          |
| `finish_upload`       | `edit`        | Checks the files and adds the post to Ready, not looked at                              |
| `update_posts`        | `edit`        | Changes text, tags, folders and flags of posts that are not published                   |
| `review_posts`        | `edit`        | Keeps images in Review, or moves them to Trash                                          |
| `organize_drafts`     | `edit`        | Marks Ready posts as looked at, trashes or restores them                                |
| `schedule_posts`      | `schedule`    | Schedules or moves posts, one by one or spread over a range, at least 1 hour ahead      |
| `unschedule_posts`    | `schedule`    | Returns scheduled posts to Ready                                                        |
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

## Sales

| Route                                                                | Purpose                                                        |
| -------------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /api/sales?state=`                                              | Rows in pages, totals per state and the browser helper's state |
| `POST /api/sales` `{ postIds, priceCents or savedPriceId, saveAs? }` | `{ added, skipped }`, at most 100 posts                        |
| `PATCH /api/sales/:id` `{ priceCents }`                              | While waiting or failed                                        |
| `POST /api/sales/:id/retry`, `POST /api/sales/retry-failed`          | Try again                                                      |
| `DELETE /api/sales/:id`                                              | Remove                                                         |

## Sale Queue (browser helper)

`/api/sale-queue`: `GET /`, `POST /`, `PATCH /:id`, `DELETE /:id`, `GET /next`, `POST /:id/heartbeat`,
`/:id/complete`, `/:id/fail`, `/cleanup`. A job goes to one helper at a time, with a lease of 30
minutes. These formats are what the installed extension uses.

---

## Automations

See `.context/features/automation.md`: `GET/POST /api/automations`, `GET/PUT/DELETE /:id`,
`/:id/state`, `/:id/duplicate`, `/:id/run`, `/:id/dismiss-notice`, `/preview`, `/tiers`.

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

`message` can be shown to a person. Codes: `account_required` 400, `account_not_signed_in` 403,
`other_account` 409, `changed` 409, `being_published` 409, `may_be_live` 409, `posting_paused` 409,
`automation_busy` 409, `limit` 429, `unavailable` 503. Validation errors are 400 with
`fields: { path: message }`.

---

## Rate Limiting

People: 600 posts scheduled or published per minute and account, counted by posts, in Redis.
ComfyUI uploads: per upload key, `COMFYUI_UPLOAD_RATE_LIMIT` per 15 minutes. Agents: the limits of
their key, and 30 requests with a wrong key per address in 15 minutes.

---

## Related Documentation

- `.context/features/automation.md` - Automation API details
- `.context/features/publishing.md` - Publishing workflow
- `.context/features/browse.md` - Browse API details
- `.context/features/sales-queue.md` - Sale queue API details
- `.context/api/headers.md` - Auth headers, CORS
- `.context/api/responses.md` - Response formats
- `.context/auth/overview.md` - OAuth flow
