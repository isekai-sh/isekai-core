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

import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import type { SaleRow, SaleState } from '@isekai/shared/api';
import { ErrorState } from '@/components/ErrorState';
import { PriceField } from '@/components/fields/PriceField';
import { LoadMore } from '@/components/LoadMore';
import { HelperNote } from '@/components/sales/HelperNote';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { MoreMenu, type MenuItem } from '@/components/shared/MoreMenu';
import { notify } from '@/components/shared/notify';
import { PageHeader } from '@/components/shared/PageHeader';
import { PostRowView } from '@/components/shared/PostRowView';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { sales } from '@/lib/api/sales';
import { formatPrice, isPrice } from '@/lib/money';
import { livePolling } from '@/lib/query-client';
import { refreshPosts, salesKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { cn } from '@/lib/utils';
import { SavedPrices } from './SavedPrices';

const TABS = [
  { state: 'waiting', label: 'Waiting', empty: 'Nothing is waiting to be listed.' },
  { state: 'listed', label: 'Listed', empty: 'Nothing is listed yet.' },
  { state: 'failed', label: 'Failed', empty: 'Nothing failed.' },
] as const;

const STATE_WORDS: Record<SaleState, string> = {
  waiting: 'Waiting',
  listing: 'Listing now',
  listed: 'Listed',
  failed: 'Failed',
};

/** ?state= is the tab, ?prices=1 opens the saved prices. */
export default function SalesPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(({ state }) => state === params.get('state')) ?? TABS[0];
  const client = useQueryClient();
  const { openPost } = usePostFromUrl();

  const query = useInfiniteQuery({
    queryKey: salesKeys.list(tab.state),
    queryFn: ({ pageParam }) => sales.list({ state: tab.state, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    ...livePolling,
  });
  const { data, error, isError, refetch } = query;
  // The newest answer has the newest totals
  const latest = data?.pages.at(-1);
  const rows = data?.pages.flatMap((page) => page.items) ?? [];
  const totals = latest && {
    waiting: latest.totals.waiting + latest.totals.listing,
    listed: latest.totals.listed,
    failed: latest.totals.failed,
  };
  const isNothingForSale = totals && totals.waiting + totals.listed + totals.failed === 0;

  const [pricing, setPricing] = useState<SaleRow | null>(null);
  const [removing, setRemoving] = useState<SaleRow | null>(null);
  const after = () => void refreshPosts(client);
  const failed = (cause: unknown) => notify(errorText(cause), { tone: 'error' });

  const retry = useMutation({
    mutationFn: (row: SaleRow) => sales.retry(row.id),
    onSuccess: (row) => notify(`“${row.post.title}” is waiting to be listed again.`),
    onError: failed,
    onSettled: after,
  });
  const retryAll = useMutation({
    mutationFn: sales.retryFailed,
    onSuccess: ({ retried }) => notify(`${retried} waiting to be listed again.`),
    onError: failed,
    onSettled: after,
  });
  const remove = useMutation({
    mutationFn: (row: SaleRow) => sales.remove(row.id),
    onSuccess: (_, row) => notify(`“${row.post.title}” was removed from Sales.`),
    onError: failed,
    onSettled: after,
  });

  const showPrices = (isOpen: boolean) =>
    setParams(
      (before) => {
        const next = new URLSearchParams(before);
        if (isOpen) next.set('prices', '1');
        else next.delete('prices');
        return next;
      },
      { replace: true }
    );

  const putUp = (
    <Button asChild>
      <Link
        to="/posts/published"
        onClick={() => notify('Choose the posts to sell, then “Put up for sale”.')}
      >
        Put up for sale
      </Link>
    </Button>
  );

  function actions(row: SaleRow) {
    if (row.state === 'listing') return undefined;
    const items: MenuItem[] = [
      ...(row.state === 'failed' ? [{ label: 'Retry', onClick: () => retry.mutate(row) }] : []),
      ...(row.state !== 'listed'
        ? [{ label: 'Change price', onClick: () => setPricing(row) }]
        : []),
      { label: 'Remove', onClick: () => setRemoving(row), danger: true },
    ];
    return (
      <>
        <span className="hidden gap-2 md:flex">
          {items.map((item) => (
            <Button
              key={item.label}
              variant={item.danger ? 'ghost' : 'outline'}
              aria-label={`${item.label}: ${row.post.title}`}
              onClick={item.onClick}
            >
              {item.label}
            </Button>
          ))}
        </span>
        <span className="md:hidden">
          <MoreMenu items={items} label={`Actions for ${row.post.title}`} />
        </span>
      </>
    );
  }

  return (
    <div>
      <PageHeader
        title="Sales"
        action={
          <>
            <Button variant="outline" onClick={() => showPrices(true)}>
              Saved prices
            </Button>
            {/* Without sales the button is in the middle of the page */}
            {!isNothingForSale && putUp}
          </>
        }
      />
      {latest && (
        <div className="mb-3">
          <HelperNote helper={latest.helper} />
        </div>
      )}
      <nav aria-label="Sales" className="mb-2 flex gap-4 border-b">
        {TABS.map(({ state, label }) => (
          <Link
            key={state}
            to={state === 'waiting' ? '/sales' : `/sales?state=${state}`}
            replace
            aria-current={state === tab.state ? 'page' : undefined}
            className={cn(
              'flex min-h-11 items-center gap-1 border-b-2 border-transparent text-sm text-muted-foreground',
              state === tab.state && 'border-primary text-foreground'
            )}
          >
            {label}
            {totals && (
              <span className={cn(state === 'failed' && totals.failed > 0 && 'text-destructive')}>
                {totals[state].toLocaleString('en-US')}
              </span>
            )}
          </Link>
        ))}
      </nav>

      {!data ? (
        isError ? (
          <ErrorState title="Sales could not be loaded" error={error} onRetry={refetch} />
        ) : (
          <ListSkeleton kind="rows" count={6} />
        )
      ) : (
        <>
          {isError && (
            <p role="alert" className="py-2 text-sm text-warning">
              Not up to date: {errorText(error)}
            </p>
          )}
          {tab.state === 'failed' && rows.length > 0 && (
            <div className="flex justify-end py-2">
              <Button
                variant="outline"
                disabled={retryAll.isPending}
                onClick={() => retryAll.mutate()}
              >
                Retry all {totals!.failed.toLocaleString('en-US')}
              </Button>
            </div>
          )}
          {rows.length === 0 ? (
            <EmptyState
              title={isNothingForSale ? 'Nothing is for sale.' : tab.empty}
              text={
                isNothingForSale
                  ? 'Choose published posts and a price. The browser helper sets it on DeviantArt.'
                  : undefined
              }
              action={isNothingForSale ? putUp : undefined}
            />
          ) : (
            <ul>
              {rows.map((row) => (
                <li key={row.id}>
                  <PostRowView
                    post={row.post}
                    note={
                      <>
                        <span className="tabular-nums">
                          {formatPrice(row.priceCents, row.currency)}
                        </span>
                        {' · '}
                        {STATE_WORDS[row.state]}
                        {row.problem && (
                          <span
                            className={cn(
                              'block [overflow-wrap:anywhere]',
                              row.state === 'failed' ? 'text-destructive' : 'text-warning'
                            )}
                          >
                            {row.problem}
                          </span>
                        )}
                      </>
                    }
                    actions={actions(row)}
                    onOpen={() => openPost(row.post.id)}
                  />
                </li>
              ))}
            </ul>
          )}
          <LoadMore {...query} />
        </>
      )}

      {pricing && <ChangePrice row={pricing} onClose={() => setPricing(null)} />}
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove “{removing?.post.title}” from Sales?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing?.state === 'listed'
                ? 'Only this list forgets it. The price stays set on DeviantArt.'
                : 'It is not listed. The post itself stays as it is.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => removing && remove.mutate(removing)}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {params.get('prices') && <SavedPrices onClose={() => showPrices(false)} />}
    </div>
  );
}

function ChangePrice({ row, onClose }: { row: SaleRow; onClose(): void }) {
  const client = useQueryClient();
  const [cents, setCents] = useState<number | null>(row.priceCents);
  const save = useMutation({
    mutationFn: () => sales.changePrice(row.id, cents!),
    onSuccess: () => {
      notify(`“${row.post.title}” is now ${formatPrice(cents!, row.currency)}.`);
      onClose();
    },
    onSettled: () => void refreshPosts(client),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Change price</DialogTitle>
          <DialogDescription>{row.post.title}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (isPrice(cents)) save.mutate();
          }}
        >
          <PriceField cents={cents} onChange={setCents} />
          {save.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorText(save.error)}
            </p>
          )}
          {!isPrice(cents) && <p className="text-xs text-muted-foreground">Enter a price.</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!isPrice(cents) || save.isPending}>
              Save price
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
