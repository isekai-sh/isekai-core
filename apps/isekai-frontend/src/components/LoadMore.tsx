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

import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import { ErrorState } from '@/components/ErrorState';

type LoadMoreProps = Pick<
  UseInfiniteQueryResult,
  'error' | 'fetchNextPage' | 'hasNextPage' | 'isFetchingNextPage' | 'isFetchNextPageError'
>;

/** End of a list from an infinite query. Loads the next page shortly before it comes into view. */
export function LoadMore({
  error,
  fetchNextPage,
  hasNextPage,
  isFetchingNextPage,
  isFetchNextPageError,
}: LoadMoreProps) {
  const ref = useRef<HTMLDivElement>(null);
  // After a failure only on request, or it would try again and again while it is in view
  const isWaiting = hasNextPage && !isFetchingNextPage && !isFetchNextPageError;

  useEffect(() => {
    if (!ref.current || !isWaiting) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void fetchNextPage();
      },
      { rootMargin: '600px' }
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [fetchNextPage, isWaiting]);

  return (
    <>
      <div ref={ref} className="h-1 shrink-0" />
      {isFetchingNextPage && (
        <div className="flex items-center justify-center py-4">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
          <span className="sr-only" role="status">
            Loading more
          </span>
        </div>
      )}
      {isFetchNextPageError && !isFetchingNextPage && (
        <ErrorState
          compact
          className="flex-none"
          title="The rest could not be loaded"
          error={error}
          onRetry={fetchNextPage}
        />
      )}
    </>
  );
}
