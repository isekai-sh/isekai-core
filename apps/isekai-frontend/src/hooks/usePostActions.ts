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
  TAB_OF_STATE,
  type BatchResult,
  type EditInput,
  type PostList,
  type PostQuery,
  type PostRow,
  type RefusedPost,
} from '@isekai/shared/api';
import { notify, type NotifyOptions } from '@/components/shared/notify';
import { posts } from '@/lib/api/posts';
import { postKeys, refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { formatServerDateTime } from '@/lib/timezone';

/** Puts the answer of the server into the loaded lists. A post that left a tab leaves its list. */
function showInLists(client: QueryClient, changed: PostRow[], isGone: boolean): void {
  const rows = new Map(changed.map((post) => [post.id, post]));
  for (const [key, data] of client.getQueriesData<InfiniteData<PostList>>({
    queryKey: postKeys.lists,
  })) {
    if (!data) continue;
    const { tab } = key[2] as PostQuery;
    const belongs = (post: PostRow) =>
      !rows.has(post.id) || (!isGone && (!tab || TAB_OF_STATE[rows.get(post.id)!.state] === tab));
    const left = data.pages.flatMap((page) => page.items).filter((post) => !belongs(post)).length;
    client.setQueryData<InfiniteData<PostList>>(key, {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        total: page.total - left,
        items: page.items.filter(belongs).map((post) => rows.get(post.id) ?? post),
      })),
    });
  }
}

const count = (number: number) => (number === 1 ? '1 post' : `${number} posts`);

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
      const result = await send(items.slice(start, start + MAX_BATCH));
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
      showInLists(client, result.posts, isGone);
      setRefused(result.refused);
      const message = result.posts.length > 0 && describe(result.posts, result.results);
      if (message) notify(...message);
      void refreshPosts(client);
      return { posts: result.posts, refused: result.refused };
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const self = (id: string) => id;
  const quietly = () => null;
  /** An undo shows its own refused posts in the same list. */
  const undo =
    <T, R extends BatchResult>(
      items: T[],
      idOf: (item: T) => string,
      send: (chunk: T[]) => Promise<R>
    ) =>
    async () => {
      await run(items, idOf, send, quietly);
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
          `${count(changed.length)} scheduled${first ? `, first ${formatServerDateTime(first)}` : ''}`,
          { undo: () => backToTimes(before) },
        ];
      }
    );

  /** Puts back the times from before. Posts that had none become Ready again. */
  async function backToTimes(before: { id: string; at: string | null }[]): Promise<void> {
    const timed = before.filter((item): item is { id: string; at: string } => item.at !== null);
    const untimed = before.filter(({ at }) => at === null).map(({ id }) => id);
    await both(
      () => run(untimed, self, posts.unschedule, quietly),
      () =>
        run(
          timed,
          ({ id }) => id,
          (items) => posts.schedule({ items }),
          quietly
        )
    );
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
          return [`${count(changed.length)} kept`, { undo: undo(before, ({ id }) => id, back) }];
        }
      ),
    reject: (ids: string[]) =>
      run(ids, self, posts.reject, (changed) => [
        `${count(changed.length)} rejected`,
        {
          undo: undo(
            changed.map(({ id }) => id),
            self,
            posts.restore
          ),
        },
      ]),
    restore: (ids: string[]) =>
      run(ids, self, posts.restore, (changed) => [`${count(changed.length)} restored`]),
    edit: (ids: string[], changes: Omit<EditInput, 'ids'>) =>
      run(
        ids,
        self,
        (chunk) => posts.edit({ ...changes, ids: chunk }),
        (changed, results) => {
          const before = results.flatMap((result) => result.before);
          const back = (items: typeof before) => posts.undoEdit({ items });
          return [`${count(changed.length)} changed`, { undo: undo(before, ({ id }) => id, back) }];
        }
      ),
    schedule,
    unschedule: (ids: string[]) =>
      run(ids, self, posts.unschedule, (changed, results) => {
        const before = results.flatMap((result) => result.before);
        return [`${count(changed.length)} unscheduled`, { undo: () => backToTimes(before) }];
      }),
    /** Ask with ConfirmPublic first. */
    publish: (ids: string[]) =>
      run(ids, self, posts.publish, (changed) => [
        `${changed.length === 1 ? '1 post goes' : `${changed.length} posts go`} out now`,
      ]),
    /** Takes rows: a post for subscribers is tried again in another way. */
    retry: async (failed: PostRow[]) => {
      const idsOf = (rows: PostRow[]) => rows.map(({ id }) => id);
      const result = await both(
        () => run(idsOf(failed.filter(({ audience }) => !audience)), self, posts.publish, quietly),
        () => run(idsOf(failed.filter(({ audience }) => audience)), self, retryOneByOne, quietly)
      );
      if (result.posts.length > 0) notify(`Trying ${count(result.posts.length)} again`);
      return result;
    },
    toReady: (ids: string[]) =>
      run(ids, self, posts.toReady, (changed) => [
        `${count(changed.length)} moved to Ready`,
        { link: { to: '/posts/ready', label: 'Show' } },
      ]),
    /** For good. `mayBeLive`: for one post, after a warning. */
    remove: (ids: string[], mayBeLive?: boolean) =>
      run(
        ids,
        self,
        (chunk) => posts.remove({ ids: chunk, ...(mayBeLive ? { mayBeLive } : {}) }),
        (changed) => [`${count(changed.length)} deleted for good`],
        true
      ),
  };
}

export type PostActions = ReturnType<typeof usePostActions>;
