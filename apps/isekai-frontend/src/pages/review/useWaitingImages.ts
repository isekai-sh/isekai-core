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

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_IDS_IN_QUERY, type PostRow } from '@isekai/shared/api';
import { useCounts } from '@/hooks/useCounts';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import {
  addRows,
  FILTERS,
  olderThanPage,
  refreshQueue,
  type Queue,
  type QueueKind,
} from './waiting-images';

const PAGE_SIZE = 48;

/**
 * The images to judge. Loaded a little ahead and kept up to date: when the counts of the menu
 * change, or anything refreshes the posts, only the newest page is read again and merged in.
 *
 * @param wanted ids on the screen, which are checked too if they are older than that page
 */
export function useWaitingImages(kind: QueueKind, wanted: () => string[]) {
  const client = useQueryClient();
  const queryKey = [...postKeys.all, 'to-judge', kind];
  const taken = useRef(new Map<string, PostRow>());
  const now = () => client.getQueryData<Queue>(queryKey);

  const query = useQuery({
    queryKey,
    staleTime: 0,
    // Opening the page again starts with current data, not with what was there before
    gcTime: 0,
    queryFn: async () => {
      const page = await posts.list({ ...FILTERS[kind], limit: PAGE_SIZE });
      const before = now();
      const ids = before
        ? olderThanPage(kind, before, page, new Set(wanted())).slice(0, MAX_IDS_IN_QUERY)
        : [];
      const rows = ids.length > 0 ? (await posts.byIds(ids)).items : [];
      return refreshQueue(kind, now(), page, { ids, rows }, new Set(taken.current.keys()));
    },
  });
  const { data } = query;

  const change = (next: (queue: Queue) => Queue) => {
    const queue = now();
    if (queue) client.setQueryData(queryKey, next(queue));
  };
  const refresh = () => client.invalidateQueries({ queryKey });

  // New images, and ones that were decided somewhere else
  const { data: counts } = useCounts();
  const total = kind === 'review' ? counts?.review.total : counts?.unchecked;
  const newest = kind === 'review' ? counts?.review.newest : counts?.ready.newest;
  useEffect(() => {
    const queue = now();
    if (total === undefined || !queue) return;
    const isNewestKnown =
      kind === 'unchecked' ||
      !newest ||
      taken.current.has(newest) ||
      queue.rows.some(({ id }) => id === newest);
    if (queue.total !== total || !isNewestKnown) void refresh();
    // Only when the counts change, or two answers that disagree would ask forever
  }, [total, newest]);

  const [loading, setLoading] = useState<{ isBusy: boolean; error: unknown }>({
    isBusy: false,
    error: null,
  });
  const isLoading = useRef(false);
  const loadMore = async () => {
    const cursor = now()?.next;
    if (!cursor || isLoading.current) return;
    isLoading.current = true;
    setLoading({ isBusy: true, error: null });
    try {
      const page = await posts.list({ ...FILTERS[kind], limit: PAGE_SIZE, cursor });
      change((queue) => ({
        ...addRows(
          kind,
          queue,
          page.items.filter(({ id }) => !taken.current.has(id))
        ),
        next: page.next,
      }));
      setLoading({ isBusy: false, error: null });
    } catch (error) {
      setLoading({ isBusy: false, error });
    } finally {
      isLoading.current = false;
    }
  };

  return {
    ...query,
    queue: data,
    now,
    refresh,
    loadMore,
    isLoadingMore: loading.isBusy,
    loadMoreError: loading.error,
    /** Out of the queue at once, before the server has answered. Follow with `confirm`. */
    take: (ids: string[]): PostRow[] => {
      const rows = now()?.rows.filter(({ id }) => ids.includes(id)) ?? [];
      for (const row of rows) taken.current.set(row.id, row);
      change((queue) => ({
        ...queue,
        rows: queue.rows.filter(({ id }) => !ids.includes(id)),
        total: queue.total - rows.length,
      }));
      return rows;
    },
    /** The server has answered: these come back, and the next answers about all of them count. */
    confirm: (ids: string[], back: PostRow[]) => {
      for (const id of ids) taken.current.delete(id);
      if (back.length > 0) {
        change((queue) => ({
          ...addRows(kind, queue, back),
          total: queue.total + back.length,
        }));
      }
    },
    /** A changed title or tags */
    update: (changed: Pick<PostRow, 'id' | 'title' | 'tags'>) =>
      change((queue) => ({
        ...queue,
        rows: queue.rows.map((row) =>
          row.id === changed.id ? { ...row, title: changed.title, tags: changed.tags } : row
        ),
      })),
  };
}

export type WaitingImages = ReturnType<typeof useWaitingImages>;
