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

import type { ReactNode } from 'react';
import { ErrorState } from '@/components/ErrorState';
import { LoadMore } from '@/components/LoadMore';
import { ActionNotes } from '@/components/post/ActionNotes';
import { PostWindows } from '@/components/post/PostWindows';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { SelectionBar, type SelectionAction } from '@/components/shared/SelectionBar';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/request';
import { cn } from '@/lib/utils';
import type { PostPage } from './usePostPage';

interface PostPageListProps {
  page: PostPage;
  kind: 'grid' | 'rows';
  /** Instead of the list when it has no post */
  empty: ReactNode;
  /** For the selection. Left out: nothing can be chosen. */
  selectionActions?: SelectionAction[];
  children: ReactNode;
}

/** Around the rows of a page: loading, failed, empty, old, selection and the next page. */
export function PostPageList({ page, kind, empty, selectionActions, children }: PostPageListProps) {
  const { list, selection, actions, windows, selectAll } = page;
  const notes = <ActionNotes actions={actions} />;

  if (list.isPending) return <ListSkeleton kind={kind} />;
  if (!list.data) {
    return (
      <ErrorState
        title="Posts could not be loaded"
        error={list.error}
        onRetry={list.refetch}
        isRetrying={list.isFetching}
      />
    );
  }
  return (
    <>
      {notes}
      {list.refreshError !== null && list.refreshError !== undefined && (
        <p role="status" className="mb-3 flex flex-wrap items-center gap-x-3 text-sm">
          <span className="text-muted-foreground">
            This list may be old. {errorText(list.refreshError)}
          </span>
          <Button variant="outline" size="sm" onClick={() => void list.refresh()}>
            Retry
          </Button>
        </p>
      )}
      {list.posts.length === 0 ? (
        empty
      ) : (
        <div className={cn(list.isPlaceholderData && 'opacity-60')}>{children}</div>
      )}
      <LoadMore {...list} />
      {selectionActions && (
        <SelectionBar
          count={selection.count}
          total={page.total}
          onSelectAll={() => void selectAll()}
          onClear={selection.clear}
          actions={selectionActions.map((action) =>
            actions.isBusy ? { ...action, disabledReason: 'Wait a moment' } : action
          )}
        />
      )}
      <PostWindows {...windows} />
    </>
  );
}
