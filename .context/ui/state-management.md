# Frontend state and data

## Server data: TanStack Query

- API calls are in `src/lib/api/<area>.ts`, on `request` from `src/lib/request.ts`; query keys are
  in `src/lib/query-keys.ts`. Types come from `@isekai/shared/api`.
- `request` sends `X-Isekai-Account` for the account of the tab, times out, repeats reads up to
  twice and never repeats a change. `errorText(error)` is the text to show.
- `useCounts` asks `GET /posts/counts` every 10 s while the tab is visible. `usePostList` then asks
  only for what is newer and re-reads loaded rows, so rows and the scroll position do not move.
- `usePostActions` is the only way pages change posts: it sends at most 100 ids per request,
  updates rows from the answer (no optimistic guesses), keeps refused ones selected and offers
  Undo. `useSelection` holds the chosen ids; `usePostFromUrl` opens the panel from `?post=`.

## Client state

Only a little lives in the client: the session (`stores/session.ts`: the signed-in accounts and
the one of this tab), the server's timezone (`stores/server-time.ts`) and branding
(`stores/whitelabel.ts`).

## Accounts

Switching an account is a full page load, so no data of one account stays in memory for another.
Anything saved in the browser is named `isekai:<account id>:<name>` (`storageKey` in
`lib/account-address.ts`); only `isekai:last-account` is shared.
