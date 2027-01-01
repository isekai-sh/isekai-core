# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Automations say when they post, such as "Every Friday at 11:00 WIB: 5 posts", with their next run. "Up next" on the Automations page lists the coming runs of all automations and whether there are enough drafts.
- `TZ` sets the timezone of the whole app. Every time is shown and entered in it, with its name, in any browser.

### Fixed

- Automations run at their planned times: also close to midnight, every hour on the hour, and once per planned time even with several publishers or a restart in the middle. After downtime, only the latest run missed that day is made up for.
- Rules that run at the same moment are logged separately, and a daily quota only counts the posts of its own rule.
- Clearing the weekdays of a rule now means every day. Before, such a rule kept its old weekdays or never ran.
- The Scheduled page shows when a post is really sent, with its random delay.
- An automation whose run crashed can be edited and deleted after 5 minutes.
- ComfyUI uploads are limited per API key (1,000 per 15 minutes, set with `COMFYUI_UPLOAD_RATE_LIMIT`) instead of 100 per IP address. Requests with a bad key are limited per IP. A refused request gets 429 with `Retry-After` and a JSON message.
- A thumbnail interrupted by a crash is generated on a later pass instead of staying missing for up to 24 hours.
- Gallery requests keep DeviantArt's reason when its error is not JSON, instead of failing with a 500.
- Curation accepts selections of up to 5,000 items. A request that is still too large gets a 413 that says so.
- When Redis is down, requests get a 503 with a clear message within a few seconds instead of hanging, also for logged-in users. All services start without Redis, reconnect by themselves and recover without a restart.
- A Redis outage at startup no longer moves sessions to PostgreSQL, which logged everyone out.
- Stopping a service lets uploads and posts finish. A post that does not finish in time is handed to the next publisher. It is not sent twice, and the try is not used up if nothing was sent.
- `publisher_active_jobs` is the real number of running jobs instead of always 0.
- Invalid input now returns 400 with a message naming the field, and a list of fields, instead of "Something went wrong".

### Changed

- **Set `TZ` before upgrading**, for example `TZ=Asia/Jakarta`, unless you want UTC. Rules keep their hours: one at 11:00 ran at 11:00 UTC and now runs at 11:00 in that timezone. Nothing runs at once after the upgrade, and automations stay on. If you use your own compose file, pass `TZ` to the backend, the publisher and the media worker.
- A new rule that runs every few hours first runs after one interval, not at once.
- **Check your settings before upgrading.** On/off settings set to `false` or `0` now really mean off. The clearest differences: `TEAM_INVITES_ENABLED=false` no longer allows anyone to join, `WHITELABEL_ENABLED=false` no longer turns whitelabeling on, and `HEALTH_CHECK_ENABLED=false` now turns the publisher's health server off, so a health check that depends on it will fail.
- Sessions are in Redis unless `SESSION_STORE=postgres` is set. Without the setting, the store used to depend on what answered at startup.
- `/api/health` only says that the API answers, without Redis and cache details. The new `/api/ready` checks PostgreSQL and Redis, and the publisher's `/ready` now checks PostgreSQL too. The compose files use them for their health checks.
- The compose files give services more time to stop: 75 seconds for the backend and the media worker, 135 for the publisher. If you use your own compose file, set `stop_grace_period` like that.
- `1` and `TRUE` now turn on `S3_FORCE_PATH_STYLE`, `DISABLE_RATE_LIMIT` and `ENABLE_ALERTS`, which only reacted to `true` before.
- These settings accept only `true`, `false`, `1` and `0`, in any case. An empty value means the default. Any other value, such as `yes`, now stops startup with a message naming the setting.

## [0.1.0-alpha.8] - 2026-01-09

### Fixed

- Return actual total count in deviations list endpoint
- Allow Chrome extension CORS requests

### Changed

- Format entire codebase with Prettier for consistent code style

## [0.1.0-alpha.7] - 2026-01-07

### Added

- Shared configuration module with single source of truth across all apps
- Comprehensive tests for shared configuration module
- YouTube-style top loading bar for better loading feedback
- Infinite scroll support for Published page
- Pre-commit quality checks documentation in development workflow

### Changed

- Complete UI redesign across frontend with improved navigation and layouts
- Redesigned Settings page with better organization
- Redesigned Published page with infinite scroll pagination
- Redesigned Scheduled page following Draft page patterns
- Enhanced Draft page UX and polished UI components

### Known Issues

- Tests temporarily disabled (emergency measure)

## [0.1.0-alpha.6] - 2026-01-05

### Added

- Configurable resource limits for Docker containers to support low-RAM VPS deployments
- Substrate methodology documentation in `.context/` directory

## [0.1.0-alpha.5] - 2025-12-31

### Added

- S3_PATH_PREFIX environment variable for multi-tenant storage support

## [0.1.0-alpha.4] - 2025-12-30

### Fixed

- Migration execution order - init migration now runs before rename migration

## [0.1.0-alpha.3] - 2025-12-28

### Added

- Storage abstraction layer to support S3 compatible object storage providers
- MinIO as default storage
- SaaS configuration based deployment features

## [0.1.0-alpha.2] - 2025-12-22

This version enables users run the application via pre-built Docker images.

### Added

- Easily run via Docker compose
- Set up unit tests in apps
- Updated Github Actions to support test, build, and Docker image push to registry

### Known Issues

- Low coverage in frontend unit tests
- Linting warnings still not addressed

## [0.1.0-alpha.1] - 2025-12-21

Initial alpha release of Isekai - A DeviantArt automation and management platform.

### Features

**Authentication & Core**

- DeviantArt OAuth 2.0 authentication
- Session-based user management
- API key system for external integrations

**Deviation Management**

- Draft system for managing unpublished work
- Scheduled queue for automated publishing
- Published history with activity tracking
- Review system for content curation

**Automation**

- Workflow automation for scheduled publishing
- Configurable automation rules
- Schedule-based triggers
- Default values management
- Dedicated publisher worker

**Exclusives & Sales**

- Exclusives Queue for managing exclusive sales
- Price preset system (fixed pricing and random ranges)
- Queue status tracking and monitoring
- Automatic retry mechanism for failed operations

**Organization**

- Gallery management with drag-and-drop ordering
- Gallery folder synchronization
- Template system for reusable deviation metadata

**Browse - Inspiration**

- Browse deviations with multiple modes (home, daily, following, tags, topics, user galleries)
- Global tag search with keyboard shortcuts (⌘/Ctrl + K)
- Intelligent caching for performance

**Technical Stack**

- Frontend: React 18, TypeScript, TanStack Query, React Router, shadcn/ui
- Backend: Express.js, PostgreSQL, Redis, Drizzle ORM
- Caching: Redis-based intelligent caching with configurable TTL
- Architecture: Monorepo structure with shared types

### Known Issues

- Still lacks comprehensive unit and e2e testing
- No test coverage
- Lots of linting warnings
- Chrome extension to execute exclusive sale is yet to be developed (separate repository)

---

## Release Notes Format

### Version Number Scheme

This project uses [Semantic Versioning](https://semver.org/):

- **v0.x.x**: Development versions (breaking changes may occur)
- **v1.0.0+**: Stable versions (breaking changes only on major version bumps)

### Pre-release Identifiers

- **alpha**: Early development, expect bugs and missing features
- **beta**: Feature-complete, testing and bug fixes
- **rc**: Release candidate, final testing before stable release

---

<!-- Template for future releases:

## [0.1.0-alpha.1] - YYYY-MM-DD

### Added
- New features

### Changed
- Changes to existing functionality

### Deprecated
- Features that will be removed in future versions

### Removed
- Features that have been removed

### Fixed
- Bug fixes

### Security
- Security improvements and fixes

-->
