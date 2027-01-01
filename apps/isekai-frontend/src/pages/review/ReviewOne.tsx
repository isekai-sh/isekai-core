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

import { useEffect, type Ref } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PostDetail, PostRow } from '@isekai/shared/api';
import { Button } from '@/components/ui/button';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { LargePicture } from './LargePicture';
import { ReviewText, type ReviewTextHandle } from './ReviewText';

interface ReviewOneProps {
  post: PostRow;
  /** The next ones, loaded ahead */
  next: PostRow[];
  isMarked: boolean;
  /** Why it stayed */
  reason?: string;
  textHandle: Ref<ReviewTextHandle>;
  onSaved(post: PostDetail): void;
  /** Opens everything else about it */
  onOpen(): void;
}

const detailOf = (id: string) => ({
  queryKey: postKeys.detail(id),
  queryFn: () => posts.get(id),
  staleTime: 30_000,
});

/** One image as large as the window allows, with its text. */
export function ReviewOne({
  post,
  next,
  isMarked,
  reason,
  textHandle,
  onSaved,
  onOpen,
}: ReviewOneProps) {
  const client = useQueryClient();
  const { data: detail } = useQuery(detailOf(post.id));
  const original = detail?.fileList[0]?.original;

  const upcoming = next.map(({ id }) => id).join();
  useEffect(() => {
    for (const { id, largePicture } of next) {
      if (largePicture) new Image().src = largePicture;
      void client.prefetchQuery(detailOf(id));
    }
  }, [client, upcoming]);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <LargePicture
        key={post.id}
        post={post}
        detail={detail}
        className="h-[calc(100dvh-20rem)] min-h-64 lg:h-[calc(100dvh-17.5rem)]"
      >
        {isMarked && (
          <span className="absolute left-2 top-2 rounded bg-destructive px-2 py-1 text-sm font-semibold text-destructive-foreground">
            Marked to reject
          </span>
        )}
      </LargePicture>
      <div className="min-w-0">
        {reason && (
          <p role="alert" className="mb-3 text-sm text-amber-300">
            Not changed: {reason}
          </p>
        )}
        {post.check && !post.check.passed && (
          <p className="mb-3 text-sm text-amber-300">
            The check found: {post.check.reasons.join(', ')}
          </p>
        )}
        <ReviewText key={post.id} post={post} onSaved={onSaved} handle={textHandle} />
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={onOpen}>
            Folder and more
          </Button>
          {original && (
            <Button variant="ghost" size="sm" asChild>
              <a href={original} target="_blank" rel="noopener noreferrer">
                Original file
              </a>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
