# Isekai Core

[![CI](https://github.com/isekai-sh/isekai-core/actions/workflows/ci.yml/badge.svg)](https://github.com/isekai-sh/isekai-core/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)

Isekai Core is an open-source, self-hosted workspace for managing artwork and artist workflows on DeviantArt. It brings an account's artwork catalog, publishing rules, galleries, commercial queues, and reusable metadata into one application. Optional ComfyUI generation feeds the same catalog as manual uploads.

Two sentences explain the app. New images go to **Review**; what you approve is **Ready**. Ready posts go out when you schedule them or when an automation takes them, and **Coming up** shows when.

## What you can do

| Page        | What it is for                                                                                                                                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home        | What needs you (failed posts, posts that may already be live, automations that cannot post, agent requests, images to review), what goes out next, how long your Ready images last, and what went out this week.       |
| Review      | Approve or reject new images, one at a time over the whole window or many in a grid. Swipe on a phone, arrow keys on a computer, and Undo.                                                                             |
| Posts       | Ready, Coming up, Published and Failed, with search over all of them and Trash. Schedule one post or 500, spread over days. Pause posting for an account.                                                              |
| Automations | What posts by itself: times of the day or every few hours, for everyone or for subscribers, oldest, newest or random. A preview of what will happen, and a history of every run with the reason when nothing went out. |
| Sales       | Put published posts up as exclusives with typed or saved prices, through the browser helper.                                                                                                                           |
| Folders     | Create, edit, delete and reorder DeviantArt gallery folders.                                                                                                                                                           |
| Generate    | Let this server run ComfyUI workflows on a schedule or to keep a stock of images.                                                                                                                                      |
| Settings    | Accounts, upload keys, the browser helper, agents, saved tags and descriptions; people and server for admins.                                                                                                          |

One browser can be signed in to up to 10 DeviantArt accounts at once. Each page address names its account, so two tabs can work on two accounts. All times are server time (`TZ`), in every browser. A published post keeps a small picture, so you can see what went out. AI agents such as Claude Code can work for you over [MCP](docs/mcp.md), within what you allow.

Commercial website actions use the separate [Isekai Chrome Extension](https://github.com/isekai-sh/isekai-chrome-extension). Generation uses a ComfyUI server with [Isekai Comfy Node](https://github.com/isekai-sh/isekai-comfy-node) installed. Neither integration is required to manage manually uploaded artwork or galleries.

## How it works

The React frontend calls an Express API. PostgreSQL stores artwork, account, template, automation, and run records; S3-compatible storage holds original media and thumbnails. Redis/BullMQ carries background jobs to the publisher and a separate media worker.

Different actions take different paths:

- Edits to posts, automations and saved text update records through the API.
- Gallery folder operations call DeviantArt directly through the API.
- Agents connect to the API at `/mcp` with their own keys.
- Publishing, generation dispatch, and maintenance run in the publisher process.
- Subscription and exclusive jobs live in PostgreSQL and are claimed through the API by the Chrome extension.
- ComfyUI executes models externally and uploads results into Review or Ready.

See [Architecture](docs/architecture.md) for editable Mermaid capability and runtime diagrams, execution paths, and source references.

## Run with Docker

You need Docker with Compose and a [DeviantArt OAuth application](https://www.deviantart.com/developers/apps). Both Compose configurations include PostgreSQL, Redis, and MinIO; an external storage account is optional.

```bash
git clone https://github.com/isekai-sh/isekai-core.git
cd isekai-core
cp .env.example .env
```

Edit `.env` before starting:

- Set `DEVIANTART_CLIENT_ID` and `DEVIANTART_CLIENT_SECRET`. Register `http://localhost:4000/api/auth/deviantart/callback` as the local OAuth redirect URI.
- Replace `SESSION_SECRET` and `ENCRYPTION_KEY` with independently generated values. Use `openssl rand -base64 32` for the session secret and `openssl rand -hex 32` for the encryption key.
- ComfyUI uploads are limited to 1,000 per API key every 15 minutes. Change it with `COMFYUI_UPLOAD_RATE_LIMIT`.
- On/off settings accept `true`, `false`, `1` or `0`. An empty value means the default, and any other value stops startup with the setting's name.
- Set `TZ` to the time zone of the instance, such as `Asia/Jakarta`. All times in the app are in it, for every user. The default is UTC. If automations exist from an older version, read [the times of automations](docs/operations.md#the-times-of-automations) first.
- To let agents connect from another computer, add its address for this server to `MCP_ALLOWED_HOSTS` (see [agents](docs/mcp.md#mcp_allowed_hosts)).
- For local HTTP, set `COOKIE_SECURE=false`. Use `true` with HTTPS.
- Keep the bundled MinIO settings for local use. `S3_ENDPOINT` is the server-facing address; `S3_PRESIGNED_ENDPOINT` and `S3_PUBLIC_URL` must be reachable by the browser.

Choose the configuration that matches what you want to run:

| Configuration         | Command                                           | Contents                                                                                           |
| --------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Images of one release | `docker compose -f docker-compose.prod.yml up -d` | API, frontend, publisher, separate media worker, and data services. Needs `ISEKAI_VERSION`.        |
| Build this checkout   | `docker compose up --build -d`                    | API, frontend, publisher, and data services. This file does not include the separate media worker. |

The release configuration runs the version in `ISEKAI_VERSION` for all services and does not build your checkout. In both configurations a one-off `migrate` service updates the database before the application services start. See [Deployment](docs/deployment.md) for upgrades, building the images and publishing a release. For source development with thumbnail processing, use the separate media-worker command below.

Default local endpoints:

| Service             | Address                                                     |
| ------------------- | ----------------------------------------------------------- |
| Application         | [localhost:3000](http://localhost:3000)                     |
| API readiness       | [localhost:4000/api/ready](http://localhost:4000/api/ready) |
| Publisher readiness | [localhost:8000/ready](http://localhost:8000/ready)         |
| MinIO console       | [localhost:9001](http://localhost:9001)                     |

The first successful sign-in becomes the instance administrator. Team onboarding is controlled in Settings. For a remote deployment, configure externally reachable frontend, API, OAuth callback, and storage URLs; replace the bundled development database/storage credentials before exposing the services. PostgreSQL, Redis, the publisher and the MinIO console answer only on the machine itself unless you [open their ports](docs/deployment.md#ports).

Use the same Compose file for lifecycle commands:

```bash
docker compose -f docker-compose.prod.yml logs -f backend publisher media-worker
docker compose -f docker-compose.prod.yml down
```

## Develop locally

Use Node.js 22.12+ within the 22.x release line, or Node.js 24+, and pnpm 9+. The current Prisma dependency also supports Node.js 20.19+, which is more specific than the root manifest's Node 20 minimum.

Start from the root `.env` copied above. For application processes running on your host, change these values:

```dotenv
DATABASE_URL=postgresql://isekai:isekai@localhost:5433/isekai
REDIS_URL=redis://localhost:6379
S3_ENDPOINT=http://localhost:9000
S3_PRESIGNED_ENDPOINT=http://localhost:9000
S3_PUBLIC_URL=http://localhost:9000/isekai-uploads
NODE_ENV=development
COOKIE_SECURE=false
VITE_API_URL=http://localhost:4000
```

The development Vite proxy preserves `/api`, so its target is the API origin without an `/api` suffix. The Docker frontend's `VITE_API_URL` instead includes `/api`, as shown in `.env.example`.

Run these commands from the repository root:

```bash
docker compose up -d postgres redis minio minio-init

# Prisma CLI runs from packages/shared; give it the host database URL explicitly.
export DATABASE_URL=postgresql://isekai:isekai@localhost:5433/isekai
pnpm install
pnpm db:generate
pnpm db:migrate
pnpm --filter @isekai/shared build
pnpm dev
```

`pnpm dev` starts the frontend, API, publisher, and shared-package watcher. In another terminal, start the media worker with the same root configuration:

```bash
DOTENV_CONFIG_PATH=../../.env pnpm --filter isekai-publisher exec tsx watch src/media-worker.ts
```

The relative dotenv path is resolved from the publisher package's working directory. The media worker exposes health/readiness on port 8001. It is separate from `pnpm dev`; without it, image uploads can queue thumbnails but those jobs will not be processed by the publisher.

Useful commands:

| Command                                                       | Purpose                                                                                                                                         |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev:frontend`, `pnpm dev:backend`, `pnpm dev:publisher` | Start an individual application.                                                                                                                |
| `pnpm build`                                                  | Build the shared package and applications.                                                                                                      |
| `pnpm db:generate`                                            | Generate the Prisma client.                                                                                                                     |
| `pnpm db:migrate`                                             | Run Prisma development migrations.                                                                                                              |
| `pnpm db:studio`                                              | Inspect the configured database with Prisma Studio.                                                                                             |
| `pnpm test`                                                   | Run the tests of every package. Tests that need a real PostgreSQL or Redis skip without `INTEGRATION_DATABASE_URL` and `INTEGRATION_REDIS_URL`. |
| `pnpm --filter isekai-frontend dev:fake`                      | Run the app with made-up data and no backend.                                                                                                   |
| `pnpm lint`                                                   | Run repository ESLint checks.                                                                                                                   |
| `pnpm format:check`                                           | Check formatting.                                                                                                                               |

Keep the database URL exported when running Prisma CLI commands. Use a development database for `db:migrate`; deployed environments use `prisma migrate deploy` with their release's migrations.

## Repository map

```text
apps/
  isekai-frontend/    React, Vite, TanStack Query, Zustand, Tailwind
  isekai-backend/     Express API, authentication, domain routes, job producers
  isekai-publisher/   Publisher/schedulers and separate media-worker entry point
packages/shared/     Prisma schema/client, types, storage, publishing and token logic
docs/                Architecture, deployment, upgrade and rollback, agents
scripts/             Release images; upgrade checks and rollback (ops/)
.context/            Implementation notes and contributor workflows
```

`packages/shared` is imported by the applications; it is not a separate service. The [Prisma schema](packages/shared/prisma/schema.prisma) and [application scripts](package.json) describe the current data model and commands. When `.context` notes and the source differ, the source is right.

## Contributing and support

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [LINTING.md](LINTING.md), and run the checks relevant to your change. Report bugs or ask questions through [GitHub Issues](https://github.com/isekai-sh/isekai-core/issues).

Isekai Core is licensed under [AGPL-3.0](LICENSE).
