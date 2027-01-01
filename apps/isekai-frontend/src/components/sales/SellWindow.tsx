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
import { useQueryClient } from '@tanstack/react-query';
import { MAX_BATCH, type PostRow } from '@isekai/shared/api';
import { PriceField } from '@/components/fields/PriceField';
import { notify } from '@/components/shared/notify';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { sales } from '@/lib/api/sales';
import { refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';

interface SellWindowProps {
  /** Published posts. Those already in Sales are left out. */
  posts: PostRow[];
  /** Also called when they were all added */
  onClose(): void;
}

/** One price for the chosen posts. */
export function SellWindow({ posts, onClose }: SellWindowProps) {
  const client = useQueryClient();
  const [cents, setCents] = useState<number | null>(null);
  const [isBusy, setBusy] = useState(false);
  const ids = posts.filter(({ inSales }) => !inSales).map(({ id }) => id);

  const sell = async () => {
    setBusy(true);
    try {
      let added = 0;
      for (let start = 0; start < ids.length; start += MAX_BATCH) {
        const postIds = ids.slice(start, start + MAX_BATCH);
        added += (await sales.add({ postIds, priceCents: cents! })).added;
      }
      notify(`${added} waiting to be listed`, { link: { to: '/sales', label: 'Show' } });
      onClose();
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    } finally {
      setBusy(false);
      void refreshPosts(client);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isBusy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Put {ids.length === 1 ? '1 post' : `${ids.length} posts`} up for sale
          </DialogTitle>
          <DialogDescription>The price is set on DeviantArt for each of them.</DialogDescription>
        </DialogHeader>
        <PriceField cents={cents} onChange={setCents} />
        <DialogFooter>
          <Button variant="outline" disabled={isBusy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={isBusy || !cents || ids.length === 0} onClick={() => void sell()}>
            Put up for sale
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
