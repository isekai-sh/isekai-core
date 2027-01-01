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
import { Check } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_BATCH, type PostRow } from '@isekai/shared/api';
import { PriceField } from '@/components/fields/PriceField';
import { notify } from '@/components/shared/notify';
import { PostPicture } from '@/components/shared/PostPicture';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { sales } from '@/lib/api/sales';
import { describePrice, isPrice } from '@/lib/money';
import { refreshPosts, salesKeys, savedPriceKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { useSavedPrices } from '@/pages/sales/SavedPrices';
import { HelperNote } from './HelperNote';

const countPosts = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'post' : 'posts'}`;

/** "30 posts waiting to be listed. 2 were already in Sales." */
function soldText(added: number, reasons: string[], leftOut: number): string {
  const others = reasons.filter((reason) => reason !== 'Already in Sales');
  const already = leftOut + reasons.length - others.length;
  const parts = [`${countPosts(added)} waiting to be listed.`];
  if (already) parts.push(`${already} ${already === 1 ? 'was' : 'were'} already in Sales.`);
  if (others.length) {
    parts.push(`${others.length} could not be added: ${[...new Set(others)].join(', ')}.`);
  }
  return parts.join(' ');
}

interface SellWindowProps {
  /** Published posts. Those already in Sales are left out. */
  posts: PostRow[];
  /** Also called when they were all added */
  onClose(): void;
}

/** "Put up for sale": one price for the chosen posts. */
export function SellWindow({ posts, onClose }: SellWindowProps) {
  const client = useQueryClient();
  const sellable = posts.filter((post) => !post.inSales);
  const leftOut = posts.length - sellable.length;

  const saved = useSavedPrices();
  const helper = useQuery({
    queryKey: [...salesKeys.all, 'helper'],
    queryFn: async () => (await sales.list({ limit: 1 })).helper,
    staleTime: 0,
  });

  // Undefined until the artist chooses; then the saved price that is marked to be first
  const [choice, setChoice] = useState<{ savedId: string } | { cents: number | null }>();
  const first = saved.data?.presets.find((price) => price.isDefault);
  const chosen = choice ?? (first ? { savedId: first.id } : { cents: null });
  const savedId = 'savedId' in chosen ? chosen.savedId : null;
  const cents = 'cents' in chosen ? chosen.cents : null;
  const [saveAs, setSaveAs] = useState('');

  // What is left to send, after a try that failed in the middle
  const [progress, setProgress] = useState<{ sent: number; added: number; skipped: string[] }>({
    sent: 0,
    added: 0,
    skipped: [],
  });
  const [isSending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  const remaining = sellable.slice(progress.sent);
  const ready = remaining.length > 0 && (savedId !== null || isPrice(cents));

  async function send() {
    setSending(true);
    setFailure(undefined);
    let { sent, added, skipped } = progress;
    try {
      while (sent < sellable.length) {
        const ids = sellable.slice(sent, sent + MAX_BATCH).map((post) => post.id);
        const answer = await sales.add(
          savedId !== null
            ? { postIds: ids, savedPriceId: savedId }
            : { postIds: ids, priceCents: cents!, saveAs: saveAs.trim() || undefined }
        );
        sent += ids.length;
        added += answer.added;
        skipped = [...skipped, ...answer.skipped.map(({ reason }) => reason)];
        setProgress({ sent, added, skipped });
      }
      notify(soldText(added, skipped, leftOut), { link: { to: '/sales', label: 'Show' } });
      onClose();
    } catch (error) {
      setFailure(
        `${added ? `${countPosts(added)} added, then it stopped. ` : ''}${errorText(error)}`
      );
    } finally {
      setSending(false);
      void refreshPosts(client);
      void client.invalidateQueries({ queryKey: savedPriceKeys.all });
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isSending && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Put {countPosts(sellable.length)} up for sale</DialogTitle>
          <DialogDescription>
            The price is set on DeviantArt for each of them.
            {leftOut > 0 &&
              ` ${leftOut} ${leftOut === 1 ? 'is' : 'are'} already in Sales and left out.`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready && !isSending) void send();
          }}
        >
          <ul aria-label="Chosen posts" className="flex gap-2 overflow-hidden">
            {sellable.slice(0, 6).map((post) => (
              <li key={post.id} title={post.title}>
                <PostPicture post={post} className="h-12 w-12 rounded" />
                <span className="sr-only">{post.title}</span>
              </li>
            ))}
          </ul>
          <div className="grid gap-2">
            <span className="text-sm font-medium">Price for each</span>
            {saved.data && saved.data.presets.length > 0 && (
              <div role="group" aria-label="Saved prices" className="flex flex-wrap gap-2">
                {saved.data.presets.map((price) => (
                  <Button
                    key={price.id}
                    type="button"
                    variant="outline"
                    aria-pressed={savedId === price.id}
                    className="aria-pressed:border-2 aria-pressed:border-primary"
                    onClick={() => setChoice({ savedId: price.id })}
                  >
                    {savedId === price.id && <Check aria-hidden="true" />}
                    {price.name} {describePrice(price)}
                  </Button>
                ))}
              </div>
            )}
            <PriceField
              cents={cents}
              placeholder={saved.data?.presets.length ? 'Or type another price' : undefined}
              onChange={(value) => setChoice({ cents: value })}
            />
          </div>
          {savedId === null && (
            <div className="grid gap-1">
              <Label htmlFor="save-price-as">Save this price as (optional)</Label>
              <Input
                id="save-price-as"
                value={saveAs}
                maxLength={100}
                placeholder="Standard"
                onChange={(event) => setSaveAs(event.target.value)}
              />
            </div>
          )}
          {helper.data && <HelperNote helper={helper.data} />}
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          {!ready && (
            <p className="text-xs text-muted-foreground">
              {remaining.length === 0 ? 'Nothing left to add.' : 'Enter a price.'}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={isSending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || isSending}>
              {isSending ? 'Adding…' : `Put ${remaining.length} up for sale`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
