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

import type { PostFilter } from '@isekai/shared/api';
import { ErrorState } from '@/components/ErrorState';
import { LoadMore } from '@/components/LoadMore';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { PostRowView } from '@/components/shared/PostRowView';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { usePostList } from '@/hooks/usePostList';

/** The rows of a tab, without any actions. Each tab gets its own list instead. */
export function PlainPostList({ filter, empty }: { filter: PostFilter; empty: string }) {
  const list = usePostList(filter);
  const { openPost } = usePostFromUrl(list.posts.map(({ id }) => id));

  if (list.isPending) return <ListSkeleton kind="rows" />;
  if (!list.data) {
    return (
      <ErrorState title="Posts could not be loaded" error={list.error} onRetry={list.refetch} />
    );
  }
  if (list.posts.length === 0) return <EmptyState title={empty} />;
  return (
    <>
      {list.posts.map((post) => (
        <PostRowView key={post.id} post={post} onOpen={() => openPost(post.id)} />
      ))}
      <LoadMore {...list} />
    </>
  );
}
