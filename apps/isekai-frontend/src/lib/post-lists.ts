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

import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  MAX_IDS_IN_QUERY,
  MAX_PAGE_SIZE,
  TAB_OF_STATE,
  type PostDetail,
  type PostList,
  type PostQuery,
  type PostRow,
} from '@isekai/shared/api';
import { posts } from '@/lib/api/posts';
import {
  automationKeys,
  comingUpKeys,
  historyKeys,
  homeKeys,
  postKeys,
  requestKeys,
  salesKeys,
} from '@/lib/query-keys';

export type ListQuery = Omit<PostQuery, 'cursor' | 'newerThan'>;
type Loaded = InfiniteData<PostList, string | undefined>;

/** Whether the post is still one of this list. A search can only be judged by the server. */
function belongsTo({ tab, unchecked, private: isPrivate }: ListQuery, post: PostRow): boolean {
  return (
    (!tab || TAB_OF_STATE[post.state] === tab) &&
    (!unchecked || !post.lookedAt) &&
    (!isPrivate || post.privateCopy)
  );
}

/** Replaces rows by their current version. `null`: it is gone. */
function replaceRows(data: Loaded, query: ListQuery, rows: Map<string, PostRow | null>): Loaded {
  const isLeft = ({ id }: PostRow) => {
    const row = rows.get(id);
    return row === undefined || (row !== null && belongsTo(query, row));
  };
  const gone = data.pages.flatMap(({ items }) => items).filter((post) => !isLeft(post)).length;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      total: page.total - gone,
      items: page.items.filter(isLeft).map((post) => rows.get(post.id) ?? post),
    })),
  };
}

/** Puts the answer of the server into everything loaded. A post that left a tab leaves its list. */
export function showChanged(client: QueryClient, changed: PostRow[], isGone = false): void {
  const rows = new Map(changed.map((post) => [post.id, isGone ? null : post]));
  for (const [key, data] of client.getQueriesData<Loaded>({ queryKey: postKeys.lists })) {
    if (data) client.setQueryData(key, replaceRows(data, key[2] as ListQuery, rows));
  }
  for (const post of isGone ? [] : changed) {
    client.setQueryData<PostDetail>(postKeys.detail(post.id), (detail) =>
      detail ? { ...detail, ...post } : undefined
    );
  }
}

/**
 * After posts changed: everything that shows them, except the lists. Those show the change
 * already, and loading all their pages again is what made the app slow.
 */
export async function refreshAround(client: QueryClient): Promise<void> {
  const areas: string[] = [
    postKeys,
    homeKeys,
    comingUpKeys,
    automationKeys,
    historyKeys,
    salesKeys,
    requestKeys,
  ].map(({ all }) => all[0]);
  await client.invalidateQueries({
    predicate: ({ queryKey: [area, part] }) =>
      areas.includes(area as string) && !(area === postKeys.all[0] && part === postKeys.lists[1]),
  });
}

/** Posts by id, in as many requests as it takes. */
export async function loadRows(ids: string[]): Promise<PostRow[]> {
  const rows: PostRow[] = [];
  for (let start = 0; start < ids.length; start += MAX_IDS_IN_QUERY) {
    rows.push(...(await posts.byIds(ids.slice(start, start + MAX_IDS_IN_QUERY))).items);
  }
  return rows;
}

/**
 * Brings a loaded list up to date: reads the loaded rows again and asks for what is newer than
 * the first. Nothing that is on the screen is thrown away, so nothing jumps.
 */
export async function updateList(client: QueryClient, query: ListQuery): Promise<void> {
  const queryKey = postKeys.list(query);
  const startOver = () =>
    client.refetchQueries({ queryKey, exact: true }, { throwOnError: true }).then(() => {});
  const before = client.getQueryData<Loaded>(queryKey)?.pages.flatMap(({ items }) => items);
  if (!before?.length) return startOver();

  const current = new Map((await loadRows(before.map(({ id }) => id))).map((row) => [row.id, row]));
  const rows = new Map(before.map(({ id }) => [id, current.get(id) ?? null]));
  const first = before.find(({ id }) => {
    const row = rows.get(id);
    return row && belongsTo(query, row);
  });
  if (!first) return startOver();

  const newer = await posts.list({ ...query, newerThan: first.id, limit: MAX_PAGE_SIZE });
  const after = client.setQueryData<Loaded>(queryKey, (data) => {
    if (!data) return data;
    const { pages, pageParams } = replaceRows(data, query, rows);
    const known = new Set(pages.flatMap(({ items }) => items.map(({ id }) => id)));
    const added = newer.items.filter(({ id }) => !known.has(id));
    return {
      pageParams,
      pages: pages.map((page, index) => ({
        ...page,
        items: index === 0 ? [...added, ...page.items] : page.items,
        total: newer.total,
      })),
    };
  });

  // More new ones than one answer holds, or one came back into the middle
  const count = new Set(after?.pages.flatMap(({ items }) => items.map(({ id }) => id))).size;
  const isWhole = after?.pages.at(-1)?.next === null;
  if (newer.items.length === MAX_PAGE_SIZE || (isWhole && count !== newer.total)) {
    await startOver();
  }
}
