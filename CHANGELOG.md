# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2027-01-02

A release about Review: one large image, its title and two answers.

There is nothing to do before you upgrade, and the database does not change.

### Added

- Review shows one image over the whole window, without a box around it. Title, tags and description wait in a panel (`E`) and can still be changed.
- On a phone, swipe right to approve and left to reject. The next image is already underneath, and a short swipe springs back.
- On a computer, `→` or `A` approves, `←` or `X` rejects, `Z` takes it back, and a click looks closer at the original file.
- Home starts with what waits in Review, how many images are Ready and how long they last, what went out today and what goes out next. It also shows the last 7 days and your other accounts.
- The menu at the side can be only icons. The button is at its bottom, or press `[`.

### Changed

- Keep is now called Approve everywhere.
- Review opens with one image on every screen. The grid, for many at once, is one click or `G` away, and the choice is remembered.
- In the view with one image, the arrow keys decide. Before, they only moved.
- Times name the zone by its offset, such as GMT+7, everywhere.

### Removed

- Skip in Review.
- The coloured line at the top of every page.

## [0.1.0] - 2027-01-01

A release about posting reliably and a simpler app. New images go to Review, what you keep is Ready, and Coming up shows what goes out when.

### Before you upgrade

- Follow [Checks and repairs for the 2027-01 update](docs/operations.md): it checks that nothing is lost and shows the way back, also after posting has started again. Going back to an older image is not enough.
- **Set `TZ`**, for example `TZ=Asia/Jakarta`, unless you want UTC. Then decide what the typed hours of your automations meant. Keep the real moment (13:00 typed in UTC ran at 20:00 in Jakarta and stays there) with `convert-times`, or keep the typed hours (13:00 is then 13:00 in `TZ`). See [the times of automations](docs/operations.md#the-times-of-automations).
- "N posts a day" becomes times spread over the day, shown on each automation with a notice. On the day of the update such an automation may post up to one extra day's number.
- Subscriber automations that were still in practice mode are switched off and wait for you.
- On/off settings are read strictly: `false` and `0` now really mean off (for example `TEAM_INVITES_ENABLED=false` no longer lets anyone join), `1` and `TRUE` turn on, and any other value stops startup with the name of the setting.
- The compose files changed: one `ISEKAI_VERSION` for all services, a `migrate` service that runs first, longer stop times, and PostgreSQL, Redis, the publisher and the MinIO console answer only on the machine itself unless you open them. If you use your own compose file or proxy, pass `TZ` to the backend, publisher and media worker, and forward `/mcp` if agents are to connect.
- Sessions are in Redis unless `SESSION_STORE=postgres` is set.

### Added

- Home: what needs you, what goes out next and what went out in the last 24 hours.
- Coming up: every scheduled post and planned automation run by day, with the likely images and how long your Ready images last.
- Pause posting for an account, until a time or until you resume. Nothing is caught up at once; waiting posts go out spaced apart.
- A history of every automation run, also of those that posted nothing, with the reason.
- A preview on each automation of what will happen, and Run now.
- Several DeviantArt accounts signed in to one browser. Each page address names its account, and each account keeps its own rights and pause.
- Review in sets of 24 or one by one, with tags for what you keep, and Undo.
- One panel for a post, one window to schedule up to 500, also spread over days, and one search over all posts.
- Add images from any page, also by dropping files, and keep working while they upload.
- Rejected images wait in Trash for 7 days and can be restored.
- Published posts keep a small picture.
- AI agents can work for you over MCP, with agent keys, permissions, limits, an activity log and your approval before anything is published at once. See [Connect an agent](docs/mcp.md).
- `TZ`: every time is shown and entered in server time, with the zone named, in any browser.
- The browser helper's last visit is shown, and you are warned when jobs wait and it is silent.
- Admins can make people admins or members, and get the address to send to new people.
- A banner says when the server does not answer, and goes away by itself. When DeviantArt has to be reconnected, every page says so at once.
- Automations shows how long Ready images last and which automation takes the most.
- Posts with more than 30 tags can be cut to 30 with one click.
- Tools to build release images from one commit, check an update, convert automation times and roll back.

### Changed

- The whole app has new pages and one menu: Home, Review, Posts, Automations, Sales, Folders, Generate and Settings. Old bookmarks go on to the new pages.
- Search finds any word in titles and tags.
- Ordinary runs of an hourly automation are one row per day in the history.
- A folder can be moved to any place from its menu, also while searching.
- ComfyUI addresses must be the final address: redirects, query strings and link-local addresses are refused. One run or stock is limited to 10,000 images.
- Words: a deviation is a post, Draft is Ready, curated is "looked at", a workflow is an automation.
- Automations are made and changed on one page with one Save. They can no longer be given a colour, icon, description or order, and there is no practice or test run.
- Posts you schedule go out at the minute you chose, without a hidden random delay, and any future time up to a year is allowed.
- Publishing at once is refused while posting is paused, and asks first, naming the account.
- Lists load as you scroll and stay current by themselves.
- Uploads are checked at once, and a file that cannot be used is named with the reason.
- Reconnect emails are gone; the app says when an account has to be reconnected.
- `/api/health` only says that the API answers; `/api/ready` also checks PostgreSQL and Redis. Each service reports its version and commit.

### Fixed

- Scheduled posts go out: drafts no longer get stuck with an old date, rate limits and DeviantArt outages are retried with delays, one account's limit no longer stops the others, and interrupted publishes are recovered.
- No double posting: every file of a post has its own state, and a publish that got no clear answer is looked up or put to you, never sent again by itself. Only posts that are still scheduled are published.
- Failures are no longer hidden: Failed shows each one with DeviantArt's reason and what to do. Refused actions on several posts say which and why.
- Automations run at their planned times, once, also near midnight and after a restart. An image that failed for subscribers no longer blocks the next, and "nothing posted" says why.
- Subscriber and sale jobs go to one browser helper at a time. Sales lists show everything, with true totals, typed and ranged prices save correctly, and more than 50 posts can be put up for sale.
- Images for several subscriber tiers are sent after their check whatever the order of the tiers. They could silently go back to Ready.
- Review no longer loses marks or decisions made while the previous ones are being saved.
- Damaged images are refused when they are added, also from ComfyUI, and added posts keep the order of the files.
- Folders: all of them load and reorder correctly, editing works, and sorting the view no longer reorders them on DeviantArt.
- Deleting a member or a post no longer loses files it should keep, and uploads are checked before they are attached.
- Saving an automation no longer erases subscriber tiers, shows old values or turns it off by accident.
- Review keys no longer decide images by accident, and unsaved text is never shown as saved.
- Uploads no longer create duplicates on retry, hang on unreadable files or go on after Cancel.
- A short outage no longer looks like a logout, load failures are no longer shown as empty lists, requests do not hang forever, and a deploy no longer leaves a blank page.
- When Redis is down, requests get a clear 503 and the services recover by themselves. Stopping a service lets running work finish.
- Failing generators pause after three failures, wait while ComfyUI is offline, and can be resumed. Finished runs stay visible; failed and cancelled runs without an image are deleted after 30 days, and each workflow is stored once, so the database stays small.
- ComfyUI uploads are limited per upload key (1,000 per 15 minutes, `COMFYUI_UPLOAD_RATE_LIMIT`) instead of per address.
- Thumbnails interrupted by a crash are made on a later pass; docker logs are capped; queued jobs are no longer evicted from Redis.

### Security

- An upload link stores only the type of file it was made for.
- What a gallery shows of its subscriber tiers is cached per account.
- Clearing the cache can no longer remove logins or publish jobs.
- The frontend container no longer gets the secrets of the other services.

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
