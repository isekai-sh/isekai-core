# Frontend components and pages

React 18, Vite, React Router, TanStack Query, Zustand, Tailwind, shadcn/ui. Dark only; colour
tokens are in `apps/isekai-frontend/src/index.css`.

## Addresses

Every page lives under its account (`/@mira/posts/ready`): the router's basename is `/@name`, so
links in code are written without it. `/login` and `/callback` are outside. Old addresses are
mapped in `src/lib/redirects.ts`; anything else is "Page not found".

| Address                                                          | Page (`src/pages/`)                   |
| ---------------------------------------------------------------- | ------------------------------------- |
| `/`                                                              | `home/HomePage`                       |
| `/review` (`?view=one`, `?set=unchecked`)                        | `review/ReviewPage`                   |
| `/posts/ready`, `coming`, `published`, `failed`, `trash` (`?q=`) | `posts/*`                             |
| `/post/:id`, `?post=:id`                                         | the post panel                        |
| `/automations`, `history`, `new`, `:id`                          | `automations/*`                       |
| `/sales`, `/folders`, `/folders/:id`, `/generate`, `/requests`   | as named                              |
| `/settings/accounts`, `connections`, `saved`, `people`, `server` | `settings/*`; the last two for admins |

## Components

| Folder (`src/components/`) | Holds                                                                                                                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frame/`                   | `Frame`, `AccountGate`, `AccountSwitcher`                                                                                                                                              |
| `shared/`                  | `PageHeader`, `TimeText`, `StateText`, `PostCard`, `PostRowView`, `SelectionBar`, `EmptyState`, `ListSkeleton`, `ConfirmPublic`, `RefusedList`, `PauseDialog`, `PauseBanner`, `notify` |
| `post/`                    | `PostPanel`, `ScheduleWindow`, `MayBeLiveDialog`, edit windows                                                                                                                         |
| `add/`                     | `AddImagesButton`, `AddImagesHost` (window, page-wide drop, progress bar)                                                                                                              |
| `fields/`                  | `FolderField`, `PriceField`, `TagField`, `DescriptionField`                                                                                                                            |
| `sales/`, `galleries/`     | sell window, folder dialogs                                                                                                                                                            |
| `ui/`                      | shadcn primitives                                                                                                                                                                      |

## Rules

- Use the words of the app: post, Review, Ready, Coming up, automation, browser helper.
  `src/words.test.ts` fails on the old ones.
- Show times with `TimeText` or `src/lib/timezone.ts`, never in the browser's zone.
- A list that could not be loaded shows `ErrorState` with Retry, never an empty state.
- Change posts only through `usePostActions`. Public actions confirm with `ConfirmPublic`,
  which names the account; reversible ones offer Undo.

## Without a backend

`pnpm --filter isekai-frontend dev:fake` runs the app on made-up data (`src/fixtures/`,
`dev/fake-api.ts`). `/fake/empty`, `new`, `paused`, `reconnect`, `slow`, `failing` and `full` switch
its state.
