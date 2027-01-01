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

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { TABS, type PostCounts, type PostList, type PostRow } from '@isekai/shared/api';
import { posts } from '@/lib/api/posts';
import { updateList, type ListQuery } from '@/lib/post-lists';
import { postKeys } from '@/lib/query-keys';
import { useCounts } from './useCounts';

/** Changes when posts came into the list or left it. */
const stateOf = (counts: PostCounts, { tab }: ListQuery) =>
  (tab ? [tab] : TABS)
    .map((one) => `${counts[one]?.total}:${counts[one]?.newest}`)
    .concat(String(counts.unchecked))
    .join();

/**
 * A list of posts, page by page. Spread the result into LoadMore at its end. It stays current by
 * itself: when the counts say that something changed, it loads only the difference.
 */
export function usePostList(filter: ListQuery) {
  const client = useQueryClient();
  const counts = useCounts();
  const [updateError, setUpdateError] = useState<unknown>(null);
  const filterKey = JSON.stringify(filter);
  const query = useInfiniteQuery({
    queryKey: postKeys.list(filter),
    queryFn: ({ pageParam }) => posts.list({ ...filter, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 0,
    // Would load every page again. The counts are read on focus instead.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Typing in the search does not blank the list
    placeholderData: keepPreviousData,
  });

  // A list that is left starts again with its first page, or opening it would load them all
  useEffect(
    () => () => {
      client.setQueryData<InfiniteData<PostList>>(
        postKeys.list(JSON.parse(filterKey) as ListQuery),
        (data) =>
          data && data.pages.length > 1
            ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }
            : data
      );
    },
    [client, filterKey]
  );

  const isLoaded = query.data !== undefined && !query.isPlaceholderData && !query.isFetching;
  const shown = useRef<{ filterKey: string; state: string } | null>(null);
  const isUpdating = useRef(false);
  const isWholeTab =
    filter.tab !== undefined &&
    Object.keys(filter).every((key) => ['tab', 'sort', 'limit'].includes(key));
  useEffect(() => {
    if (!counts.data || !isLoaded || isUpdating.current) return;
    const state = stateOf(counts.data, filter);
    if (shown.current?.filterKey !== filterKey) shown.current = { filterKey, state };
    // Also when it came back to an earlier state, which the list may have missed
    const total = query.data?.pages.at(-1)?.total;
    const isMissing = isWholeTab && counts.data[filter.tab!]?.total !== total;
    if (shown.current.state === state && !isMissing) return;

    isUpdating.current = true;
    updateList(client, filter)
      .then(() => {
        shown.current = { filterKey, state };
        setUpdateError(null);
      })
      // Tries again with the next counts
      .catch((error) => {
        shown.current = { filterKey, state: '' };
        setUpdateError(error);
      })
      .finally(() => {
        isUpdating.current = false;
      });
  }, [counts.dataUpdatedAt, isLoaded, filterKey]);

  const rows = useMemo(() => {
    // A post that moved between two requests can be on two pages
    const byId = new Map<string, PostRow>();
    for (const page of query.data?.pages ?? []) {
      for (const post of page.items) byId.set(post.id, post);
    }
    return [...byId.values()];
  }, [query.data]);

  return {
    ...query,
    posts: rows,
    total: query.data?.pages.at(-1)?.total,
    /** Why the rows may be old. They are still shown. */
    refreshError: query.data
      ? (updateError ??
        (query.isRefetchError ? query.error : null) ??
        (counts.data ? counts.error : null))
      : null,
    refresh: async () => {
      await Promise.all([query.refetch(), counts.refetch()]);
      setUpdateError(null);
    },
  };
}
