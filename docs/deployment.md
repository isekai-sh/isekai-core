# Deployment

`docker-compose.prod.yml` runs one release: the API, the frontend, the publisher, the media worker and the data services. This page is about that file.

## Settings of a deployment

Copy `.env.example` to `.env` next to the compose file. Besides the settings in the [README](../README.md#run-with-docker):

| Variable                                                                     | Default             | Meaning                                                                                               |
| ---------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------- |
| `ISEKAI_VERSION`                                                             | none, required      | The release that all services run, such as `0.1.0-alpha.13`. Without it, Compose stops with an error. |
| `ISEKAI_IMAGE_PREFIX`                                                        | `ghcr.io/isekai-sh` | Where the images come from.                                                                           |
| `TZ`                                                                         | `UTC`               | The time zone of the instance.                                                                        |
| `MCP_ALLOWED_HOSTS`                                                          | empty               | More names under which [agents](mcp.md#mcp_allowed_hosts) reach the API.                              |
| `POSTGRES_BIND`, `REDIS_BIND`, `PUBLISHER_HEALTH_BIND`, `MINIO_CONSOLE_BIND` | `127.0.0.1`         | The address on which each of these ports answers.                                                     |
| `POSTGRES_IMAGE`, `REDIS_IMAGE`, `MINIO_IMAGE`, `MINIO_MC_IMAGE`             | pinned in the file  | Other images for the data services.                                                                   |

A variable in the shell wins over `.env`. Check the result with `docker compose -f docker-compose.prod.yml config`.

### Time zone

The instance has one time zone, set with `TZ` for the migrations, the API, the publisher and the media worker. Every time in the app is in that zone, whatever the zone of the browser. The database stores UTC.

Use a name such as `Asia/Jakarta`. After a change, run `docker compose -f docker-compose.prod.yml up -d`, because a restart alone keeps the old value. A change of `TZ` on a running installation keeps the hours of automations as typed: a rule for 11:00 then runs at 11:00 in the new zone.

The upgrade from a version before 2027-01 is different, because there the typed hours were in the time zone of each account, normally UTC. You choose what they meant:

- **Keep the real moment.** 13:00 typed in UTC ran at 20:00 in Jakarta and stays at 20:00 in Jakarta: the script `convert-times` rewrites the hours once.
- **Keep the typed hours.** 13:00 then runs at 13:00 in the zone of `TZ`.

Decide before the new publisher first starts. [The times of automations](operations.md#the-times-of-automations) has the command and the details.

### Ports

Only the frontend (3000), the API (4000) and the S3 API of MinIO (9000) answer to other machines, because browsers use them. To open another port, set its `_BIND` variable to an address of the machine or to `0.0.0.0`, and change the default passwords first.

### Logs

Docker keeps at most five files of 50 MB per service. A lost connection to PostgreSQL, Redis or ComfyUI is logged once when it starts and once when it is over.

## Upgrade

**The upgrade to the 2027-01 release changes a lot of the database. Follow [Checks and repairs for the 2027-01 update](operations.md) instead of the short steps below**: it checks that nothing is lost, converts the times of automations and shows the way back. Everybody may have to sign in once more, and a compose file or proxy of your own needs the settings above.

For other upgrades:

1. Take a dump of the database. Migrations are not undone by going back to an older version. [The way back](operations.md#back-to-the-version-before) from 2027-01 has its own script.
2. Set `ISEKAI_VERSION` in `.env`.
3. Stop the old application services, so that none of them works on the database while it changes. Running posts get time to finish.

   ```bash
   docker compose -f docker-compose.prod.yml stop frontend backend publisher media-worker
   ```

4. Start the new version. It returns when every service is ready.

   ```bash
   docker compose -f docker-compose.prod.yml up -d --wait
   ```

The one-off service `migrate` updates the database first, and the others wait until it has finished. If it fails, none of them starts; `docker compose -f docker-compose.prod.yml logs migrate` says why. It runs again on each `up`, which does nothing if the database is up to date.

Keep the name of the Compose project, which is the name of the folder or `COMPOSE_PROJECT_NAME`. The volumes are named after it, so with another name Compose starts with empty ones. Keep the major version of PostgreSQL too, with `POSTGRES_IMAGE` if needed.

### Check what runs

```bash
curl http://localhost:4000/api/health   # API
curl http://localhost:3000/health       # Frontend
curl http://localhost:8000/health       # Publisher
docker compose -f docker-compose.prod.yml exec media-worker wget -qO- http://localhost:8001/health
```

Each answers with its `version` and `commit`. They must be the same everywhere. The images carry both as the labels `org.opencontainers.image.version` and `org.opencontainers.image.revision`.

## Build the images yourself

```bash
scripts/build-images.sh
```

It builds the three images from the current commit with the version in `package.json`. It refuses a working tree with changes, and a version that is already the tag of another commit. Files that git ignores do not get into the images. The build needs the network for the base images and the packages. It pushes nothing.

To run them on another machine with the same processor type, copy them there. `--pull never` makes sure that Compose uses these and not the images of the registry:

```bash
version=0.1.0-alpha.13
docker save ghcr.io/isekai-sh/isekai-{backend,frontend,publisher}:$version | gzip > isekai-$version.tar.gz
# On the other machine
gunzip -c isekai-$version.tar.gz | docker load
docker compose -f docker-compose.prod.yml up -d --wait --pull never
```

## Publish a release

1. Set the new `version` in the root `package.json`. It is the only place.
2. When the commit is on `main`, tag it with `v` and the version, such as `v0.1.0-alpha.13`, and push the tag.

The tag starts the workflow [Docker](../.github/workflows/docker-publish.yml). It stops if the tag is not the version in `package.json`. Otherwise it builds the three images for amd64 and arm64 and pushes them to `ghcr.io` with the version and `latest`, for a stable version also with `major.minor` and `major`. It deploys nothing, and it makes no GitHub release. Publishing a release for the tag starts no second build. The workflow [CI](../.github/workflows/ci.yml), with the tests, runs for pushes to `main` and for pull requests, not for tags.

These images are a separate build of the same commit, not copies of images built with the script.
