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

import { useMemo } from 'react';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { PostQuery, PostRow } from '@isekai/shared/api';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';

/** A list of posts, page by page. Spread the result into LoadMore at its end. */
export function usePostList(filter: Omit<PostQuery, 'cursor' | 'newerThan'>) {
  const query = useInfiniteQuery({
    queryKey: postKeys.list(filter),
    queryFn: ({ pageParam }) => posts.list({ ...filter, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 0,
    // Typing in the search does not blank the list
    placeholderData: keepPreviousData,
  });

  const rows = useMemo(() => {
    // A post that moved between two requests can be on two pages
    const byId = new Map<string, PostRow>();
    for (const page of query.data?.pages ?? []) {
      for (const post of page.items) byId.set(post.id, post);
    }
    return [...byId.values()];
  }, [query.data]);

  return { ...query, posts: rows, total: query.data?.pages.at(-1)?.total };
}
