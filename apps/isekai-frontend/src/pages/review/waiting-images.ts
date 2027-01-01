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

import type { PostFilter, PostList, PostRow } from '@isekai/shared/api';

/** `unchecked`: Ready images that nobody has looked at yet, with the same page. */
export type QueueKind = 'review' | 'unchecked';

export const FILTERS: Record<QueueKind, PostFilter> = {
  review: { tab: 'review' },
  unchecked: { tab: 'ready', unchecked: true },
};

/** What is still to judge, as far as it is loaded, newest first. */
export interface Queue {
  rows: PostRow[];
  /** Where the older ones go on. Null: everything is loaded. */
  next: string | null;
  /** On the server, also those that are not loaded */
  total: number;
}

export const belongs = (kind: QueueKind, { state, lookedAt }: PostRow) =>
  kind === 'review' ? state === 'review' : state === 'ready' && !lookedAt;

/** The server sorts by the same date. */
export const dateOf = (kind: QueueKind, { keptAt, addedAt }: PostRow) =>
  kind === 'review' ? addedAt : (keptAt ?? addedAt);

/** Every image once, newest first. Of two with the same id the first counts. */
function inOrder(kind: QueueKind, rows: PostRow[]): PostRow[] {
  const byId = new Map<string, PostRow>();
  for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => dateOf(kind, b).localeCompare(dateOf(kind, a)));
}

/** Adds older images, or ones that come back. */
export function addRows(kind: QueueKind, queue: Queue, rows: PostRow[]): Queue {
  return { ...queue, rows: inOrder(kind, [...rows, ...queue.rows]) };
}

/** Of the wanted images those that the newest page says nothing about, because they are older. */
export function olderThanPage(
  kind: QueueKind,
  queue: Queue,
  page: PostList,
  wanted: ReadonlySet<string>
): string[] {
  const last = page.items.at(-1);
  if (!last || page.next === null) return [];
  const inPage = new Set(page.items.map(({ id }) => id));
  return queue.rows
    .filter(
      (row) => wanted.has(row.id) && !inPage.has(row.id) && dateOf(kind, row) <= dateOf(kind, last)
    )
    .map(({ id }) => id);
}

/**
 * Brings what is loaded up to date with the newest page, without loading the rest again.
 *
 * @param checked what the server says about images that are older than the page
 * @param taken images that were just decided. An answer from before that can still hold them.
 */
export function refreshQueue(
  kind: QueueKind,
  queue: Queue | undefined,
  page: PostList,
  checked: { ids: string[]; rows: PostRow[] },
  taken: ReadonlySet<string>
): Queue {
  const isFree = ({ id }: PostRow) => !taken.has(id);
  const last = page.items.at(-1);
  if (!queue || !last || page.next === null) {
    return { rows: page.items.filter(isFree), next: page.next, total: page.total };
  }

  const inPage = new Set(page.items.map(({ id }) => id));
  const asked = new Set(checked.ids);
  const older = queue.rows.filter(
    (row) => !inPage.has(row.id) && !asked.has(row.id) && dateOf(kind, row) <= dateOf(kind, last)
  );
  const rows = inOrder(kind, [
    ...page.items,
    ...checked.rows.filter((row) => belongs(kind, row)),
    ...older,
  ]).filter(isFree);

  // So many arrived that there is a gap, or one came back in the middle: read on from this page.
  // What is known already is then only replaced.
  const isJoined = queue.rows.some(({ id }) => inPage.has(id));
  const isMissing = queue.next === null && rows.length + taken.size < page.total;
  return { rows, next: isJoined && !isMissing ? queue.next : page.next, total: page.total };
}
