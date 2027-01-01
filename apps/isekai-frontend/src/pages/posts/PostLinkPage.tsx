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

import { useQuery } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router-dom';
import { ErrorState } from '@/components/ErrorState';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { postAddress } from '@/hooks/usePostFromUrl';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { ApiError } from '@/lib/request';

/** The permanent link of a post. Goes on to the tab that the post is in now. */
export default function PostLinkPage() {
  const id = useParams().id!;
  const { data, error, refetch } = useQuery({
    queryKey: postKeys.detail(id),
    queryFn: () => posts.get(id),
  });

  if (data) return <Navigate to={postAddress(data)} replace />;
  if (error instanceof ApiError && error.status === 404) {
    return <EmptyState title="This post was deleted." />;
  }
  if (error) {
    return <ErrorState title="This post could not be loaded" error={error} onRetry={refetch} />;
  }
  return <ListSkeleton kind="rows" count={4} />;
}
