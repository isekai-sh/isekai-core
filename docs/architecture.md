# Isekai Core architecture

Isekai Core manages an artist's artwork catalog and the workflows around it. A per-account `Deviation` record (a "post" in the app) connects media files, metadata, review and publication state, and optional generation or commercial work. Manually uploaded artwork and generated artwork use the same catalog.

These diagrams describe the source as inspected on 2027-01-01. They show capabilities and process boundaries, not a particular running deployment. Edit the Mermaid blocks directly; the first view groups product capabilities, while the second shows how they execute.

## Capability view

```mermaid
flowchart LR
    templates["Saved text and prices<br/>Tags, descriptions, prices"]
    generation["Generation<br/>Connections, recipes, run reports"]
    artwork["Review and Posts<br/>Ready, Coming up, Published, Failed<br/>Bulk edit, schedule, Trash"]
    automation["Automations<br/>Times, audience, selection, defaults<br/>Forecast and run history"]
    commercial["Sales and subscribers<br/>Exclusives and tier posts<br/>Through the browser helper"]
    gallery["Gallery management<br/>DeviantArt folders and contents"]
    accounts["Accounts and administration<br/>Several accounts per browser<br/>Upload keys, agent keys, people"]
    home["Home<br/>What needs a person<br/>What comes up, what went out"]
    agents["Agents over MCP<br/>Look, prepare, schedule<br/>Publish after approval"]

    generation -->|uploads| artwork
    templates -->|metadata| artwork
    templates -->|price presets| commercial
    artwork -->|Ready images| automation
    automation -->|publish or submit| artwork
    automation -->|optional commercial work| commercial
    artwork -->|published items| commercial
    gallery -->|publishing destinations| artwork
    accounts -.->|account context| artwork
    agents -->|within their permissions| artwork
    artwork -.->|failures, images to review| home
    automation -.->|next runs, blocked automations| home
    generation -.->|paused generators, silent servers| home

    classDef catalog fill:#e7f5ff,stroke:#1971c2,color:#102a43;
    classDef capability fill:#f8f9fa,stroke:#868e96,color:#212529;
    class artwork catalog;
    class templates,generation,automation,commercial,gallery,accounts,home,agents capability;
```

The cards are capabilities within one application. Account context applies across the workspace, and Home reads existing state. The commercial card covers two distinct workflows: exclusive listings for published items, and submission to subscribers of a private Sta.sh copy.

| Capability                  | Implementation                                                                                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Review and Posts            | [frame and routes](../apps/isekai-frontend/src/App.tsx), [post routes](../apps/isekai-backend/src/routes/posts.ts), [one state per post](../apps/isekai-backend/src/lib/post-row.ts), [review page](../apps/isekai-frontend/src/pages/review/ReviewPage.tsx).    |
| Automations                 | [routes](../apps/isekai-backend/src/routes/automations.ts), [history](../apps/isekai-backend/src/routes/history.ts), [selection and forecast](../packages/shared/src/automations/forecast.ts), [scheduler](../apps/isekai-publisher/src/jobs/auto-scheduler.ts). |
| Pause and Coming up         | [pause](../apps/isekai-backend/src/lib/pause.ts), [resume times](../packages/shared/src/publisher/resume-times.ts), [forecast route](../apps/isekai-backend/src/routes/coming-up.ts).                                                                            |
| Sales and subscribers       | [sales](../apps/isekai-backend/src/routes/sales.ts), [helper sale queue](../apps/isekai-backend/src/routes/sale-queue.ts), [subscription jobs](../apps/isekai-backend/src/routes/subscription-queue.ts).                                                         |
| Folders                     | [gallery routes](../apps/isekai-backend/src/routes/galleries.ts), [pages](../apps/isekai-frontend/src/pages/folders/FoldersPage.tsx).                                                                                                                            |
| Saved text and prices       | [templates](../apps/isekai-backend/src/routes/templates.ts), [price presets](../apps/isekai-backend/src/routes/price-presets.ts).                                                                                                                                |
| Generation                  | [routes](../apps/isekai-backend/src/routes/generation.ts), [dispatcher](../apps/isekai-publisher/src/queues/generation.ts), [scheduler and monitor](../apps/isekai-publisher/src/jobs/generation-scheduler.ts).                                                  |
| Accounts and administration | [sign-in](../apps/isekai-backend/src/routes/auth.ts), [accounts of a session](../apps/isekai-backend/src/lib/session-accounts.ts), [upload keys](../apps/isekai-backend/src/routes/api-keys.ts), [admin](../apps/isekai-backend/src/routes/admin.ts).            |
| Home                        | [route](../apps/isekai-backend/src/routes/home.ts), [what needs a person](../apps/isekai-backend/src/lib/needs-you.ts), [page](../apps/isekai-frontend/src/pages/home/HomePage.tsx).                                                                             |
| Agents                      | [endpoint](../apps/isekai-backend/src/mcp/endpoint.ts), [tools](../apps/isekai-backend/src/mcp/tools/index.ts), [key checks](../apps/isekai-backend/src/lib/agent-access.ts), [guide](mcp.md).                                                                   |

## Runtime view

```mermaid
flowchart TB
    ui["React frontend<br/>All pages"]
    agent["AI agent<br/>MCP client"]

    subgraph processes["Core application processes"]
        api["Express API<br/>Auth, domain routes, job producers"]
        publisher["Publisher process<br/>Schedulers, publishing, generation<br/>Token maintenance, recovery, cleanup"]
        media["Media worker<br/>Sharp thumbnail processing"]
    end

    subgraph data["Shared data services"]
        db[("PostgreSQL / Prisma<br/>Accounts, catalog, rules, runs<br/>Browser jobs and results")]
        redis[("Redis / BullMQ<br/>Background jobs, cache, sessions")]
        storage[("S3-compatible storage<br/>Originals and thumbnails")]
    end

    ui -->|HTTP, session cookie, account header| api
    agent -->|MCP with an agent key| api
    ui <-->|presigned upload and media URLs| storage
    api <-->|owned records| db
    api -->|enqueue jobs| redis
    redis -->|jobs| publisher
    redis -->|thumbnail jobs| media
    publisher <-->|rules and execution state| db
    media -->|variant metadata| db
    api -->|Comfy upload bytes| storage
    storage -->|original media| publisher
    media <-->|read originals, write thumbnails| storage

    classDef process fill:#e7f5ff,stroke:#1971c2,color:#102a43;
    class api,publisher,media process;
```

The publisher box is one process containing several workers and schedulers. The media worker has its own entry point and process, although it shares the publisher package and container image. The API submits worker jobs through Redis and shared records; it does not call a publisher HTTP execution endpoint.

The [API entry point](../apps/isekai-backend/src/index.ts), [publisher entry point](../apps/isekai-publisher/src/index.ts), and [media entry point](../apps/isekai-publisher/src/media-worker.ts) define these boundaries. [Production Compose](../docker-compose.prod.yml) declares all three processes, which start after its one-off `migrate` service has updated the database. [Source-build Compose](../docker-compose.yml) currently omits the media worker; see the [README](../README.md#develop-locally) for running it separately.

### External integration paths

The API and publisher below are the same processes shown above. Folder requests use the API directly; model execution and commercial website actions cross separate integration boundaries.

```mermaid
flowchart LR
    api["Express API"]
    publisher["Publisher process"]
    da["DeviantArt<br/>OAuth, galleries, Sta.sh, publishing"]
    comfy["ComfyUI server<br/>Workflow and model execution<br/>Isekai upload node"]
    chrome["Chrome extension<br/>Commercial website actions"]

    api <-->|OAuth, galleries, browse| da
    publisher -->|Sta.sh upload and publish| da
    publisher -->|dispatch and poll status| comfy
    comfy -->|API-key upload| api
    chrome <-->|claim, heartbeat, result| api
    chrome -->|website operations| da

    classDef external fill:#fff4e6,stroke:#d9480f,color:#431407;
    class da,comfy,chrome external;
```

## Data ownership

- **PostgreSQL** owns account identities, artwork and file metadata, review decisions, saved text and prices, automations and their runs, pause state, agent keys and requests, generation snapshots, and browser-job state. The [Prisma schema](../packages/shared/prisma/schema.prisma) defines their relationships.
- **Redis** carries BullMQ jobs, delays, and retries, and supports caches and sessions. [Session storage](../apps/isekai-backend/src/lib/session-store.ts) uses Redis, or PostgreSQL with `SESSION_STORE=postgres`. Browser commercial jobs remain database records even though other background work uses Redis.
- **Object storage** owns the bytes: originals and thumbnail derivatives. After publishing, one 400 px picture of a post is kept until the post is deleted. The [storage library](../packages/shared/src/storage/service.ts) uses S3-compatible operations; MinIO is bundled with Compose, and endpoints are configurable.
- **Shared code** in `packages/shared` provides types, database access, storage, publisher logic, and token coordination. It is an imported library, not a service or additional persistence layer.
- **External systems** execute their own work: DeviantArt stores remote gallery/publication state, ComfyUI runs models, and the Chrome extension operates the DeviantArt website. Core records identifiers and outcomes needed for its workflows.

## Accounts, time and pause

A session holds up to ten signed-in accounts and no "current" one. Each request names its account in the `X-Isekai-Account` header, which the app takes from the page address (`/@name/...`); the server accepts only accounts of that session. Admin rights are read from the database for the named account on every request.

One time zone, `TZ`, applies to the whole installation. The database stores UTC; automation times, quotas of agent keys and every time the app shows are in `TZ`.

A paused account (`users.posting_paused_at`) publishes nothing: the publish lock refuses it, automations log the run as skipped, and the browser helper gets no subscriber jobs. Sales go on. On resume, overdue posts get new times with gaps between them.

## Execution paths

### Edit or upload artwork

Edits go from the UI to authenticated API routes and PostgreSQL. Saved tags and descriptions are applied while editing; saved prices set listing prices.

For a browser upload, the API returns a presigned storage URL. The browser uploads the bytes directly to storage, then calls `/api/uploads/complete` to attach the file to a post. Comfy uploads instead send a multipart file to `/api/comfyui/upload`, and agents use upload links followed by a copy to a key that has no link. All request thumbnail jobs for supported images.

Sources: [add images](../apps/isekai-frontend/src/components/add/uploads.ts), [upload routes](../apps/isekai-backend/src/routes/uploads.ts), [Comfy ingest](../apps/isekai-backend/src/routes/comfyui.ts), [agent upload](../apps/isekai-backend/src/mcp/tools/uploads.ts), [thumbnail processor](../apps/isekai-publisher/src/lib/thumbnail-processor.ts).

### Manage folders

Opening or changing a folder calls the API, which obtains the account's DeviantArt authorization and performs the corresponding remote gallery request. These operations return their result directly rather than entering the publishing queue. Gallery destinations can also be selected on local artwork or supplied by automation defaults.

Source: [gallery routes](../apps/isekai-backend/src/routes/galleries.ts).

### Schedule and publish

Schedule and Publish now update the post and create a BullMQ job. Each automation time is planned ahead and claimed once; the run takes Ready images (looked-at ones first), applies the defaults, schedules them or prepares them for subscribers, and writes one row of history with what happened and why. The forecast behind Coming up and the automation preview calls the same selection code. A missed stretch is logged as one row.

The publisher reads original media from storage, uploads it to Sta.sh, and publishes it when requested. It records the resulting identifiers and state in PostgreSQL. Each file has its own state, saved before and after its publish call, so a retry skips the files that are live. A file whose call got no clear answer is never sent again on its own: the publisher looks for it in the account's gallery, and otherwise the artist decides. Retries, account-token handling, and recovery jobs run in the publisher process. Successful publication can create an exclusive-sale job when the automation enables it.

Sources: [queue producers](../apps/isekai-backend/src/queues/deviation-publisher.ts), [selection](../packages/shared/src/automations/select-images.ts), [scheduler](../apps/isekai-publisher/src/jobs/auto-scheduler.ts), [shared publishing logic](../packages/shared/src/publisher/core.ts), [file publishing](../apps/isekai-publisher/src/lib/file-publisher.ts), [gallery check](../apps/isekai-publisher/src/lib/reconcile.ts), [DeviantArt adapter](../apps/isekai-publisher/src/lib/deviantart.ts).

### Complete commercial website actions

Exclusive and subscription queues use PostgreSQL records exposed through authenticated claim/result endpoints. The extension requests the next item and reports success or failure. Subscription jobs additionally use heartbeat/lease handling and validate the exact target-tier set; live completion requires evidence that the item was submitted and left Sta.sh.

Before a submission the publisher may first upload a private copy to Sta.sh; the browser job becomes claimable once its identifier is there. Each job is first checked by the helper without submitting, and is sent only after that check passes.

Sources: [exclusive queue](../apps/isekai-backend/src/routes/sale-queue.ts), [subscription queue](../apps/isekai-backend/src/routes/subscription-queue.ts).

### Generate artwork

A manual run or enabled inventory/time rule snapshots a saved workflow into a generation-run record and queues its ID. The dispatcher coordinates access to the configured ComfyUI server, checks its queue/history, and submits the workflow. Core does not execute the model itself. An automatic generator is paused after three failed runs in a row until someone resumes it, and creates nothing while its server is offline.

The Isekai upload node returns outputs to the same catalog, entering Review or Ready according to the upload policy. Linked uploads and Comfy history reconciliation update run state; the UI retrieves reports through the API.

Sources: [run creation](../apps/isekai-backend/src/routes/generation.ts), [dispatch](../apps/isekai-publisher/src/queues/generation.ts), [monitoring](../apps/isekai-publisher/src/jobs/generation-scheduler.ts), [ingest policy](../apps/isekai-backend/src/routes/comfyui.ts).

### Observe and maintain the workspace

Home gathers what needs a person, what comes up and what went out in the last 24 hours, each part by itself, so one that fails does not hide the others. Settings has accounts, connections (ComfyUI, the browser helper, agents, upload keys), saved text and, for admins, people and server. API keys authorize the ComfyUI node and the browser helper; agent keys only `/mcp`. Background processes refresh tokens, recover interrupted work, end unanswered agent requests, forget agent activity after 90 days, empty Trash, delete stored objects from a durable list and reconcile thumbnails.

Sources: [Home](../apps/isekai-backend/src/routes/home.ts), [admin routes](../apps/isekai-backend/src/routes/admin.ts), [agent requests](../apps/isekai-backend/src/lib/agent-requests.ts), [authentication middleware](../apps/isekai-backend/src/middleware/auth.ts), [publisher startup](../apps/isekai-publisher/src/index.ts), [media startup](../apps/isekai-publisher/src/media-worker.ts).

## API surfaces beyond the current navigation

The registered [browse routes](../apps/isekai-backend/src/routes/browse.ts) implement feeds, tag search, topics, related artwork, and deviation details, with [Redis/database caching](../apps/isekai-backend/src/lib/browse-cache.ts). There is no Browse/Inspiration page in the current [frontend route tree](../apps/isekai-frontend/src/App.tsx). Database-only note models likewise do not establish a current notes screen.

Core also has [instance/branding configuration](../apps/isekai-backend/src/routes/config.ts) and an optional configured [control-plane health reporter](../apps/isekai-backend/src/lib/health-reporter.ts). These supporting integrations do not make provisioning or billing part of Core's workspace architecture.
