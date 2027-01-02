/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { useState } from 'react';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import {
  MAX_BATCH,
  type BatchResult,
  type EditInput,
  type PostList,
  type PostRow,
  type RefusedPost,
} from '@isekai/shared/api';
import { notify, type NotifyOptions } from '@/components/shared/notify';
import { posts } from '@/lib/api/posts';
import { refreshAround, showChanged } from '@/lib/post-lists';
import { postKeys } from '@/lib/query-keys';
import { ApiError, errorText } from '@/lib/request';
import { watchSent } from '@/lib/sent-posts';
import { formatServerDateTime } from '@/lib/timezone';

/** A large selection reaches the limit per minute. Then it goes on by itself. */
const MAX_LIMIT_WAIT_MS = 65_000;

/** "Moonlit Lantern", or "20 posts" */
const named = (changed: PostRow[]) =>
  changed.length === 1 ? changed[0].title : `${changed.length.toLocaleString('en-US')} posts`;
const are = (changed: PostRow[]) => (changed.length === 1 ? 'is' : 'are');
const go = (changed: PostRow[]) => (changed.length === 1 ? 'goes' : 'go');

/** When the server did not answer, it did not say the titles either. */
function withTitles(client: QueryClient, refused: RefusedPost[]): RefusedPost[] {
  const untitled = new Set(refused.filter(({ title }) => title === null).map(({ id }) => id));
  if (untitled.size === 0) return refused;
  const titles = new Map<string, string>();
  for (const [, data] of client.getQueriesData<InfiniteData<PostList>>({
    queryKey: postKeys.lists,
  })) {
    for (const { id, title } of data?.pages.flatMap(({ items }) => items) ?? []) {
      if (untitled.has(id)) titles.set(id, title);
    }
  }
  return refused.map((post) => ({ ...post, title: post.title ?? titles.get(post.id) ?? null }));
}

async function afterLimit<R>(send: () => Promise<R>): Promise<R> {
  try {
    return await send();
  } catch (error) {
    const wait = error instanceof ApiError && error.code === 'limit' ? error.retryAfterMs : null;
    if (wait === null || wait === undefined || wait > MAX_LIMIT_WAIT_MS) throw error;
    await new Promise((resolve) => setTimeout(resolve, wait));
    return send();
  }
}

/** Sends chunks one after another. After a failure the rest is not tried. */
async function inChunks<T, R extends BatchResult>(
  items: T[],
  idOf: (item: T) => string,
  send: (chunk: T[]) => Promise<R>,
  onProgress: (done: number) => void
): Promise<{ results: R[]; posts: PostRow[]; refused: RefusedPost[] }> {
  const results: R[] = [];
  const refused: RefusedPost[] = [];
  for (let start = 0; start < items.length; start += MAX_BATCH) {
    if (start > 0) onProgress(start);
    try {
      const chunk = items.slice(start, start + MAX_BATCH);
      const result = await (start > 0 ? afterLimit(() => send(chunk)) : send(chunk));
      results.push(result);
      refused.push(...result.refused);
    } catch (error) {
      const reason = errorText(error);
      refused.push(...items.slice(start).map((item) => ({ id: idOf(item), title: null, reason })));
      break;
    }
  }
  return { results, posts: results.flatMap((result) => result.posts), refused };
}

/** There is no batch for posts for subscribers. */
async function retryOneByOne(ids: string[]): Promise<BatchResult> {
  const result: BatchResult = { posts: [], refused: [] };
  for (const id of ids) {
    try {
      result.posts.push(await posts.retrySubscriber(id));
    } catch (error) {
      result.refused.push({ id, title: null, reason: errorText(error) });
    }
  }
  return result;
}

/**
 * The only way a page changes posts. Every action answers with the changed posts and the refused
 * ones and never throws, so a page does: `selection.keep(result.refused.map(({ id }) => id))`.
 */
export function usePostActions() {
  const client = useQueryClient();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [refused, setRefused] = useState<RefusedPost[]>([]);

  async function run<T, R extends BatchResult>(
    items: T[],
    idOf: (item: T) => string,
    send: (chunk: T[]) => Promise<R>,
    /** What to say. Nothing if it is null. */
    describe: (changed: PostRow[], results: R[]) => [string, NotifyOptions?] | null,
    /** The posts of the answer do not exist any more */
    isGone = false
  ): Promise<BatchResult> {
    setBusy(true);
    setRefused([]);
    try {
      const result = await inChunks(items, idOf, send, (done) =>
        setProgress({ done, total: items.length })
      );
      const refused = withTitles(client, result.refused);
      showChanged(client, result.posts, isGone);
      setRefused(refused);
      const message = result.posts.length > 0 && describe(result.posts, result.results);
      if (message) notify(...message);
      void refreshAround(client);
      return { posts: result.posts, refused };
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const self = (id: string) => id;
  const quietly = () => null;
  /** Posts come back into the middle of a list, and only the server knows where. */
  const taken = (text: string) => {
    notify(text);
    return client.invalidateQueries({ queryKey: postKeys.lists });
  };
  /** An undo shows its own refused posts in the same list. */
  const undo =
    <T, R extends BatchResult>(
      items: T[],
      idOf: (item: T) => string,
      send: (chunk: T[]) => Promise<R>
    ) =>
    async () => {
      const { posts: back } = await run(items, idOf, send, quietly);
      if (back.length > 0) await taken(`Undone for ${named(back)}`);
    };

  const schedule = (items: { id: string; at: string }[]) =>
    run(
      items,
      ({ id }) => id,
      (chunk) => posts.schedule({ items: chunk }),
      (changed, results) => {
        const before = results.flatMap((result) => result.before);
        const first = changed
          .map(({ goesOutAt }) => goesOutAt)
          .filter(Boolean)
          .sort()[0];
        return [
          changed.length === 1
            ? `${named(changed)} goes out ${first ? formatServerDateTime(first) : 'later'}`
            : `${named(changed)} scheduled, first ${first ? formatServerDateTime(first) : 'later'}`,
          { undo: () => backToTimes(before) },
        ];
      }
    );

  /** Puts back the times from before. Posts that had none become Ready again. */
  async function backToTimes(before: { id: string; at: string | null }[]): Promise<void> {
    const timed = before.filter((item): item is { id: string; at: string } => item.at !== null);
    const untimed = before.filter(({ at }) => at === null).map(({ id }) => id);
    const { posts: back } = await both(
      () => run(untimed, self, posts.unschedule, quietly),
      () =>
        run(
          timed,
          ({ id }) => id,
          (items) => posts.schedule({ items }),
          quietly
        )
    );
    if (back.length > 0) await taken(`Undone for ${named(back)}`);
  }

  /** Two actions that are one for the person, so their refused posts are shown together. */
  async function both(...actions: (() => Promise<BatchResult>)[]): Promise<BatchResult> {
    const all: BatchResult = { posts: [], refused: [] };
    for (const action of actions) {
      const result = await action();
      all.posts.push(...result.posts);
      all.refused.push(...result.refused);
    }
    setRefused(all.refused);
    return all;
  }

  return {
    isBusy,
    /** From the second request on */
    progress,
    /** For RefusedList */
    refused,
    clearRefused: () => setRefused([]),

    keep: (ids: string[], addTags?: string[]) =>
      run(
        ids,
        self,
        (chunk) => posts.keep({ ids: chunk, addTags }),
        (changed, results) => {
          const before = results.flatMap((result) => result.before);
          const back = (items: typeof before) => posts.undoKeep({ items });
          return [`${named(changed)} approved`, { undo: undo(before, ({ id }) => id, back) }];
        }
      ),
    reject: (ids: string[]) =>
      run(ids, self, posts.reject, (changed) => [
        `${named(changed)} rejected`,
        {
          undo: undo(
            changed.map(({ id }) => id),
            self,
            posts.restore
          ),
        },
      ]),
    restore: (ids: string[]) =>
      run(ids, self, posts.restore, (changed) => [`${named(changed)} restored`]),
    edit: (ids: string[], changes: Omit<EditInput, 'ids'>) =>
      run(
        ids,
        self,
        (chunk) => posts.edit({ ...changes, ids: chunk }),
        (changed, results) => {
          const before = results.flatMap((result) => result.before);
          const back = (items: typeof before) => posts.undoEdit({ items });
          return [`${named(changed)} changed`, { undo: undo(before, ({ id }) => id, back) }];
        }
      ),
    schedule,
    unschedule: (ids: string[]) =>
      run(ids, self, posts.unschedule, (changed, results) => {
        const before = results.flatMap((result) => result.before);
        return [
          `${named(changed)} ${are(changed)} in Ready again and ${changed.length === 1 ? 'has' : 'have'} no time`,
          { undo: () => backToTimes(before) },
        ];
      }),
    /** Ask with ConfirmPublic first. */
    publish: (ids: string[]) =>
      run(ids, self, posts.publish, (changed) => {
        watchSent(client, changed, []);
        return [`${named(changed)} ${go(changed)} out now`];
      }),
    /** Takes rows: a post for subscribers is tried again in another way. */
    retry: async (failed: PostRow[]) => {
      const idsOf = (rows: PostRow[]) => rows.map(({ id }) => id);
      const result = await both(
        () => run(idsOf(failed.filter(({ audience }) => !audience)), self, posts.publish, quietly),
        () => run(idsOf(failed.filter(({ audience }) => audience)), self, retryOneByOne, quietly)
      );
      if (result.posts.length > 0) {
        watchSent(client, result.posts, failed);
        notify(`Trying ${named(result.posts)} again now`);
      }
      return result;
    },
    toReady: (ids: string[]) =>
      run(ids, self, posts.toReady, (changed) => [
        `${named(changed)} ${are(changed)} in Ready again`,
        { link: { to: '/posts/ready', label: 'Show' } },
      ]),
    /** For good. `mayBeLive`: for one post, after a warning. */
    remove: (ids: string[], mayBeLive?: boolean) =>
      run(
        ids,
        self,
        (chunk) => posts.remove({ ids: chunk, ...(mayBeLive ? { mayBeLive } : {}) }),
        (changed) => [`${named(changed)} deleted for good`],
        true
      ),
  };
}

export type PostActions = ReturnType<typeof usePostActions>;
