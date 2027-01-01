# Isekai Core architecture

Isekai Core manages an artist's artwork catalog and the workflows around it. A per-account `Deviation` record connects media files, metadata, curation state, publication state, and optional generation or commercial work. Manually uploaded artwork and generated artwork use the same catalog.

These diagrams describe the source as inspected on 2026-09-09. They show capabilities and process boundaries, not a particular running deployment. Edit the Mermaid blocks directly; the first view groups product capabilities, while the second shows how they execute.

## Capability view

```mermaid
flowchart LR
    templates["Templates and pricing<br/>Tags, descriptions, price presets"]
    generation["Generation<br/>Connections, recipes, run reports"]
    artwork["Artwork workspace<br/>Review, Draft, Scheduled, Published<br/>Curate, bulk edit, trash and restore"]
    automation["Automation rules<br/>Timing, selection, defaults<br/>Test previews and execution logs"]
    commercial["Commercial queues<br/>Exclusives and subscriptions<br/>Prices, target tiers, dry runs"]
    gallery["Gallery management<br/>DeviantArt folders and contents"]
    accounts["Accounts and administration<br/>OAuth, API keys, auth health<br/>Team and instance settings"]
    home["Home<br/>What needs a person<br/>What comes up, what went out"]

    generation -->|uploads| artwork
    templates -->|metadata| artwork
    templates -->|price presets| commercial
    artwork -->|eligible drafts| automation
    automation -->|publish or stage| artwork
    automation -->|optional commercial work| commercial
    artwork -->|published items| commercial
    gallery -->|publishing destinations| artwork
    accounts -.->|account context| artwork
    artwork -.->|failures, images to review| home
    automation -.->|next runs, blocked automations| home
    generation -.->|paused generators, silent servers| home

    classDef catalog fill:#e7f5ff,stroke:#1971c2,color:#102a43;
    classDef capability fill:#f8f9fa,stroke:#868e96,color:#212529;
    class artwork catalog;
    class templates,generation,automation,commercial,gallery,accounts,home capability;
```

The cards are capabilities within one application. Account context applies across the workspace, and Home reads existing state. The commercial card covers two distinct workflows: exclusive listings for published items, and subscription submission for drafts staged in Sta.sh.

| Capability                  | Implementation                                                                                                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Artwork workspace           | [Navigation](../apps/isekai-frontend/src/components/ScrollableLayout.tsx), [artwork routes](../apps/isekai-backend/src/routes/deviations.ts), [review](../apps/isekai-backend/src/routes/review.ts), and [curation/trash](../apps/isekai-backend/src/routes/curation.ts).                                                |
| Automation rules            | [Workflow configuration](../apps/isekai-backend/src/routes/automations.ts), [schedule rules](../apps/isekai-backend/src/routes/automation-schedule-rules.ts), [metadata defaults](../apps/isekai-backend/src/routes/automation-default-values.ts), and [scheduler](../apps/isekai-publisher/src/jobs/auto-scheduler.ts). |
| Commercial queues           | [Exclusive jobs](../apps/isekai-backend/src/routes/sale-queue.ts) and [subscription jobs](../apps/isekai-backend/src/routes/subscription-queue.ts), including browser claim and result endpoints.                                                                                                                        |
| Galleries                   | [Gallery screen](../apps/isekai-frontend/src/pages/Galleries.tsx) and [DeviantArt gallery routes](../apps/isekai-backend/src/routes/galleries.ts).                                                                                                                                                                       |
| Templates and pricing       | [Templates screen](../apps/isekai-frontend/src/pages/Templates.tsx), [template records](../apps/isekai-backend/src/routes/templates.ts), and [price presets](../apps/isekai-backend/src/routes/price-presets.ts).                                                                                                        |
| Generation                  | [Connections, recipes, and runs](../apps/isekai-backend/src/routes/generation.ts), [dispatcher](../apps/isekai-publisher/src/queues/generation.ts), and [generation scheduler/monitor](../apps/isekai-publisher/src/jobs/generation-scheduler.ts).                                                                       |
| Accounts and administration | [OAuth](../apps/isekai-backend/src/routes/auth.ts), [API keys](../apps/isekai-backend/src/routes/api-keys.ts), [admin routes](../apps/isekai-backend/src/routes/admin.ts), and [Settings](../apps/isekai-frontend/src/pages/Settings.tsx).                                                                               |
| Home                        | [Home](../apps/isekai-backend/src/routes/home.ts), [what needs a person](../apps/isekai-backend/src/lib/needs-you.ts), and the [Home page](../apps/isekai-frontend/src/pages/home/HomePage.tsx).                                                                                                                         |

## Runtime view

```mermaid
flowchart TB
    ui["React frontend<br/>All workspace capabilities"]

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

    ui -->|HTTP and session cookie| api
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

The API and publisher below are the same processes shown above. Gallery requests use the API directly; model execution and commercial website actions cross separate integration boundaries.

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

- **PostgreSQL** owns account identities, artwork and file metadata, curation decisions, templates, price presets, automation rules/logs, generation snapshots, and browser-job state. The [Prisma schema](../packages/shared/prisma/schema.prisma) defines their relationships.
- **Redis** carries BullMQ jobs, delays, and retries, and supports caches and sessions. [Session storage](../apps/isekai-backend/src/lib/session-store.ts) uses Redis, or PostgreSQL with `SESSION_STORE=postgres`. Browser commercial jobs remain database records even though other background work uses Redis.
- **Object storage** owns the bytes: originals and thumbnail derivatives. The [storage library](../packages/shared/src/storage/service.ts) uses S3-compatible operations; MinIO is bundled with Compose, and endpoints are configurable.
- **Shared code** in `packages/shared` provides types, database access, storage, publisher logic, and token coordination. It is an imported library, not a service or additional persistence layer.
- **External systems** execute their own work: DeviantArt stores remote gallery/publication state, ComfyUI runs models, and the Chrome extension operates the DeviantArt website. Core records identifiers and outcomes needed for its workflows.

## Execution paths

### Edit or upload artwork

Catalog, curation, and template edits go from the UI to authenticated API routes and PostgreSQL. Tag and description templates are applied while editing artwork; price presets supply commercial listing settings.

For a browser upload, the API returns a presigned storage URL. The browser uploads the bytes directly to storage, then calls `/api/uploads/complete` to attach the file metadata to an artwork record. Comfy uploads instead send a multipart file to `/api/comfyui/upload`, where the API stores it and creates the catalog records. Both paths request thumbnail jobs for supported images.

Sources: [browser uploader](../apps/isekai-frontend/src/components/DeviationUploader.tsx), [upload routes](../apps/isekai-backend/src/routes/uploads.ts), [Comfy ingest](../apps/isekai-backend/src/routes/comfyui.ts), [thumbnail processor](../apps/isekai-publisher/src/lib/thumbnail-processor.ts).

### Manage galleries

Opening or changing a gallery calls the API, which obtains the account's DeviantArt authorization and performs the corresponding remote gallery request. These operations return their result directly rather than entering the publishing queue. Gallery destinations can also be selected on local artwork or supplied by automation defaults.

Source: [gallery routes](../apps/isekai-backend/src/routes/galleries.ts).

### Schedule and publish

A manual schedule or Publish now request updates the artwork state and creates a BullMQ job. Automated workflows select eligible drafts, prefer curated inventory, apply configured defaults, and enqueue publication or Sta.sh staging work according to their rules.

The publisher reads original media from storage, uploads it to Sta.sh, and publishes it when requested. It records the resulting identifiers and state in PostgreSQL. Each file has its own state, saved before and after its publish call, so a retry skips the files that are live. A file whose call got no clear answer is never sent again on its own: the publisher looks for it in the account's gallery, and otherwise the artist decides. Retries, account-token handling, and recovery jobs run in the publisher process. Successful publication can create an exclusive-sale job when the automation enables it.

Sources: [queue producers](../apps/isekai-backend/src/queues/deviation-publisher.ts), [scheduler](../apps/isekai-publisher/src/jobs/auto-scheduler.ts), [shared publishing logic](../packages/shared/src/publisher/core.ts), [file publishing](../apps/isekai-publisher/src/lib/file-publisher.ts), [gallery check](../apps/isekai-publisher/src/lib/reconcile.ts), [DeviantArt adapter](../apps/isekai-publisher/src/lib/deviantart.ts).

### Complete commercial website actions

Exclusive and subscription queues use PostgreSQL records exposed through authenticated claim/result endpoints. The extension requests the next item and reports success or failure. Subscription jobs additionally use heartbeat/lease handling and validate the exact target-tier set; live completion requires evidence that the item was submitted and left Sta.sh.

Subscription preparation can first enqueue a publisher job to stage a draft in Sta.sh. The browser job becomes claimable once its Sta.sh identifier is available. A dry run validates the browser path without completing the live website submission.

Sources: [exclusive queue](../apps/isekai-backend/src/routes/sale-queue.ts), [subscription queue](../apps/isekai-backend/src/routes/subscription-queue.ts).

### Generate artwork

A manual run or enabled inventory/time rule snapshots a saved workflow into a generation-run record and queues its ID. The dispatcher coordinates access to the configured ComfyUI server, checks its queue/history, and submits the workflow. Core does not execute the model itself. An automatic generator is paused after three failed runs in a row until someone resumes it, and creates nothing while its server is offline.

The Isekai upload node returns outputs to the same catalog, entering Review or Draft according to the effective upload policy. Linked uploads and Comfy history reconciliation update run state; the UI retrieves reports through the API.

Sources: [run creation](../apps/isekai-backend/src/routes/generation.ts), [dispatch](../apps/isekai-publisher/src/queues/generation.ts), [monitoring](../apps/isekai-publisher/src/jobs/generation-scheduler.ts), [ingest policy](../apps/isekai-backend/src/routes/comfyui.ts).

### Observe and maintain the workspace

Home gathers what needs a person, what comes up and what went out in the last 24 hours, each part by itself, so one that fails does not hide the others. Settings exposes account authorization health and admin-only team/instance operations. OAuth establishes browser sessions; API keys authorize external integrations. Background processes refresh tokens, recover interrupted work, remove expired trash, clean up storage, and reconcile thumbnails.

Sources: [Home](../apps/isekai-backend/src/routes/home.ts), [admin routes](../apps/isekai-backend/src/routes/admin.ts), [authentication middleware](../apps/isekai-backend/src/middleware/auth.ts), [publisher startup](../apps/isekai-publisher/src/index.ts), [media startup](../apps/isekai-publisher/src/media-worker.ts).

## API surfaces beyond the current navigation

The registered [browse routes](../apps/isekai-backend/src/routes/browse.ts) implement feeds, tag search, topics, related artwork, and deviation details, with [Redis/database caching](../apps/isekai-backend/src/lib/browse-cache.ts). There is no Browse/Inspiration page in the current [frontend route tree](../apps/isekai-frontend/src/App.tsx). Database-only note models likewise do not establish a current notes screen.

Core also has [instance/branding configuration](../apps/isekai-backend/src/routes/config.ts) and an optional configured [control-plane health reporter](../apps/isekai-backend/src/lib/health-reporter.ts). These supporting integrations do not make provisioning or billing part of Core's workspace architecture.
