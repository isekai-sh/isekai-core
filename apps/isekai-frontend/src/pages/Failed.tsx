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

import { useCallback, useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  CalendarClock,
  Check,
  CheckCircle,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { FailedActionDialog } from '@/components/FailedActionDialog';
import { FailedTableRow } from '@/components/FailedTableRow';
import { MayBeLiveDialog } from '@/components/MayBeLiveDialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  countDeviations,
  errorText,
  useFailedActions,
  type FailedAction,
  type RefusedPost,
} from '@/hooks/useFailedActions';
import { deviations } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import type { Deviation } from '@isekai/shared';

const PAGE_SIZE = 50;

export function Failed() {
  const username = useAuthStore((state) => state.user?.username);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [chosenIds, setChosenIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [request, setRequest] = useState<{
    type: FailedAction['type'];
    posts: Deviation[];
  } | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);

  const {
    data,
    error,
    isLoading,
    isFetching,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['deviations', 'failed', 'list'],
    queryFn: ({ pageParam }) =>
      deviations.list({ status: 'failed', page: pageParam, limit: PAGE_SIZE }),
    getNextPageParam: (lastPage, allPages) =>
      allPages.length * PAGE_SIZE < lastPage.total ? allPages.length + 1 : undefined,
    initialPageParam: 1,
  });

  const { run, isRunning, refused, clearRefused, refresh } = useFailedActions((refusedPosts) => {
    // What was refused stays selected, for another action
    const refusedIds = new Set(refusedPosts.map(({ id }) => id));
    setChosenIds((chosen) => new Set([...chosen].filter((id) => refusedIds.has(id))));
  });

  const handleObserver = useCallback(
    ([target]: IntersectionObserverEntry[]) => {
      if (target.isIntersecting && hasNextPage && !isFetchingNextPage) fetchNextPage();
    },
    [fetchNextPage, hasNextPage, isFetchingNextPage]
  );

  useEffect(() => {
    const element = loadMoreRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(handleObserver, { rootMargin: '100px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [handleObserver]);

  const loaded = data?.pages.flatMap((page) => page.deviations) ?? [];
  const totalCount = data?.pages.at(-1)?.total ?? 0;
  const query = searchQuery.toLowerCase();
  const visible = query
    ? loaded.filter(
        ({ title, tags }) =>
          title.toLowerCase().includes(query) ||
          tags?.some((tag) => tag.toLowerCase().includes(query))
      )
    : loaded;

  // Every normal action is refused for a deviation that may be live, so it cannot be chosen.
  // Only what can be seen counts as selected.
  const selectable = visible.filter((deviation) => !deviation.mayBeLive);
  const selected = selectable.filter((deviation) => chosenIds.has(deviation.id));
  const mayBeLiveCount = loaded.filter((deviation) => deviation.mayBeLive).length;
  const checking = loaded.find(({ id, mayBeLive }) => id === checkingId && mayBeLive);

  const toggleSelectAll = () =>
    setChosenIds(
      selected.length === selectable.length ? new Set() : new Set(selectable.map(({ id }) => id))
    );

  const toggleSelect = (id: string) => {
    const next = new Set(chosenIds);
    if (!next.delete(id)) next.add(id);
    setChosenIds(next);
  };

  const ask = (type: FailedAction['type'], posts: Deviation[]) => setRequest({ type, posts });

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Toolbar */}
      <Card className="mb-3 flex-shrink-0">
        <CardContent className="p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {selected.length === 0 ? (
              <div className="relative">
                <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search failed..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-8 w-64 pl-8 text-sm"
                />
              </div>
            ) : (
              <>
                <Button
                  onClick={() => setChosenIds(new Set())}
                  variant="outline"
                  size="sm"
                  className="h-8"
                >
                  Clear selection
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => ask('retry', selected)}
                    size="sm"
                    className="h-8"
                    disabled={isRunning}
                  >
                    <RotateCcw className="h-4 w-4" />
                    Retry
                  </Button>
                  <Button
                    onClick={() => ask('schedule', selected)}
                    variant="outline"
                    size="sm"
                    className="h-8"
                    disabled={isRunning}
                  >
                    <CalendarClock className="h-4 w-4" />
                    Schedule
                  </Button>
                  <Button
                    onClick={() => ask('draft', selected)}
                    variant="outline"
                    size="sm"
                    className="h-8"
                    disabled={isRunning}
                  >
                    <Undo2 className="h-4 w-4" />
                    Back to draft
                  </Button>
                  <Button
                    onClick={() => ask('delete', selected)}
                    variant="outline"
                    size="sm"
                    className="h-8"
                    disabled={isRunning}
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete
                  </Button>
                </div>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      {refused.length > 0 && <RefusedList refused={refused} onDismiss={clearRefused} />}

      {/* Table */}
      <Card className="flex-1 flex flex-col min-h-0 rounded-lg overflow-hidden">
        <CardContent className="p-0 flex-1 flex flex-col min-h-0">
          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <div
                role="status"
                aria-label="Loading"
                className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"
              />
            </div>
          ) : !data ? (
            <div className="flex-1 flex items-center justify-center p-4">
              <div className="text-center text-muted-foreground">
                <AlertCircle className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p className="text-lg font-medium mb-2">Failed deviations could not be loaded</p>
                <p className="text-sm mb-4">{errorText(error)}</p>
                <Button
                  onClick={() => void refetch()}
                  variant="outline"
                  size="sm"
                  disabled={isFetching}
                >
                  Try again
                </Button>
              </div>
            </div>
          ) : visible.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-4">
              <div className="text-center text-muted-foreground">
                <CheckCircle className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p className="text-lg font-medium mb-2">
                  {query ? 'No match' : 'No failed deviations'}
                </p>
                <p className="text-sm">
                  {query
                    ? `None of the ${loaded.length} loaded deviations match your search`
                    : 'Deviations that could not be published wait here until you decide'}
                </p>
              </div>
            </div>
          ) : (
            <Table wrapperClassName="flex-1 min-h-0">
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow className="border-b border-border hover:bg-transparent">
                  <TableHead className="w-12 pl-4 bg-card text-center">
                    <Checkbox
                      checked={selected.length === selectable.length && selectable.length > 0}
                      onCheckedChange={toggleSelectAll}
                      disabled={selectable.length === 0}
                      aria-label="Select all"
                    />
                  </TableHead>
                  <TableHead className="w-16 bg-card">Preview</TableHead>
                  <TableHead className="bg-card">Deviation</TableHead>
                  <TableHead className="hidden bg-card md:table-cell">Failed</TableHead>
                  <TableHead className="pr-4 bg-card text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((deviation) => (
                  <FailedTableRow
                    key={deviation.id}
                    deviation={deviation}
                    username={username}
                    isSelected={chosenIds.has(deviation.id) && !deviation.mayBeLive}
                    isBusy={isRunning}
                    onSelect={() => toggleSelect(deviation.id)}
                    onRetry={() => run({ type: 'retry', posts: [deviation] })}
                    onSchedule={() => ask('schedule', [deviation])}
                    onReturnToDraft={() => ask('draft', [deviation])}
                    onDelete={() => ask('delete', [deviation])}
                    onCheck={() => setCheckingId(deviation.id)}
                  />
                ))}
              </TableBody>
            </Table>
          )}
          {/* Load more trigger. Always there, so that it is observed from the first render. */}
          <div ref={loadMoreRef} className="h-1" />
          {isFetchingNextPage && (
            <div className="flex items-center justify-center py-4">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          )}
          {loaded.length > 0 && (
            <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 border-t bg-muted/30 text-xs text-muted-foreground">
              <span>
                {query
                  ? `Showing ${visible.length} of ${loaded.length} loaded (${totalCount} total)`
                  : `Showing ${loaded.length} of ${totalCount} failed`}
                {mayBeLiveCount > 0 && ` · ${mayBeLiveCount} to check first`}
              </span>
              {selected.length > 0 && (
                <span className="flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5" />
                  {selected.length} selected
                </span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <FailedActionDialog
        request={request}
        onClose={() => setRequest(null)}
        onConfirm={(action) => {
          setRequest(null);
          run(action);
        }}
      />
      {checking && (
        <MayBeLiveDialog
          key={checking.id}
          deviation={checking}
          username={username}
          onClose={() => setCheckingId(null)}
          refresh={refresh}
        />
      )}
    </div>
  );
}

function RefusedList({ refused, onDismiss }: { refused: RefusedPost[]; onDismiss: () => void }) {
  return (
    <div
      role="alert"
      className="mb-3 flex max-h-40 flex-shrink-0 items-start gap-3 overflow-y-auto rounded-lg border border-destructive/50 p-3 text-sm"
    >
      <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">{countDeviations(refused.length)} did not change</p>
        <ul className="space-y-1 text-muted-foreground">
          {refused.map(({ id, title, reason }) => (
            <li key={id} className="[overflow-wrap:anywhere]">
              <span className="text-foreground">{title}</span>: {reason}
            </li>
          ))}
        </ul>
      </div>
      <Button
        onClick={onDismiss}
        variant="ghost"
        size="sm"
        className="h-6 w-6 p-0"
        aria-label="Dismiss"
      >
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}
