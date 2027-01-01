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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { ErrorState } from '@/components/ErrorState';
import { PriceField } from '@/components/fields/PriceField';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { pricePresets, type PricePreset } from '@/lib/api/sales';
import { describePrice, isPrice } from '@/lib/money';
import { savedPriceKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';

export const useSavedPrices = () =>
  useQuery({ queryKey: savedPriceKeys.all, queryFn: pricePresets.list });

/** The saved prices, with everything that can be done with them. */
export function SavedPrices({ onClose }: { onClose(): void }) {
  // A price, a new one, or the list
  const [editing, setEditing] = useState<PricePreset | 'new' | null>(null);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {editing === null
              ? 'Saved prices'
              : editing === 'new'
                ? 'New saved price'
                : 'Edit price'}
          </DialogTitle>
          <DialogDescription>
            Prices you use often. Choose one when you put posts up for sale.
          </DialogDescription>
        </DialogHeader>
        {editing === null ? (
          <PriceList onEdit={setEditing} />
        ) : (
          <PriceForm price={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PriceList({ onEdit }: { onEdit(price: PricePreset | 'new'): void }) {
  const client = useQueryClient();
  const { data, error, isPending, refetch } = useSavedPrices();
  const [deleting, setDeleting] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => pricePresets.delete(id),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: savedPriceKeys.all });
      setDeleting(null);
    },
  });

  if (isPending) return <ListSkeleton kind="rows" count={3} />;
  if (!data) {
    return (
      <ErrorState compact title="Prices could not be loaded" error={error} onRetry={refetch} />
    );
  }
  const add = (
    <Button className="justify-self-start" onClick={() => onEdit('new')}>
      <Plus /> New price
    </Button>
  );
  if (data.presets.length === 0) {
    return <EmptyState title="No saved prices yet." action={add} />;
  }
  return (
    <>
      <ul className="divide-y">
        {data.presets.map((price) => (
          <li key={price.id} className="py-2">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {price.name}
                  {price.isDefault && (
                    <span className="ml-2 font-normal text-muted-foreground">Used first</span>
                  )}
                </p>
                <p className="text-sm tabular-nums text-muted-foreground">
                  {describePrice(price)}
                  {price.minPrice && price.maxPrice ? ', picked at random' : ''}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Edit ${price.name}`}
                onClick={() => onEdit(price)}
              >
                <Pencil />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Delete ${price.name}`}
                onClick={() => {
                  remove.reset();
                  setDeleting(price.id);
                }}
              >
                <Trash2 />
              </Button>
            </div>
            {deleting === price.id && (
              <div role="group" aria-label="Delete price" className="mt-2 space-y-2 text-sm">
                <p>Delete “{price.name}”? Sales that have this price keep it.</p>
                {remove.error && (
                  <p role="alert" className="text-destructive">
                    {errorText(remove.error)}
                  </p>
                )}
                <div className="flex gap-2">
                  <Button
                    variant="destructive"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(price.id)}
                  >
                    Delete
                  </Button>
                  <Button variant="outline" onClick={() => setDeleting(null)}>
                    Keep it
                  </Button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {add}
    </>
  );
}

function PriceForm({ price, onDone }: { price: PricePreset | null; onDone(): void }) {
  const client = useQueryClient();
  const [name, setName] = useState(price?.name ?? '');
  const [kind, setKind] = useState(price?.minPrice ? 'range' : 'fixed');
  const [fixed, setFixed] = useState<number | null>(price?.price || null);
  const [lowest, setLowest] = useState<number | null>(price?.minPrice ?? null);
  const [highest, setHighest] = useState<number | null>(price?.maxPrice ?? null);
  const [isDefault, setDefault] = useState(price?.isDefault ?? false);

  const isRange = kind === 'range';
  const missing = !name.trim()
    ? 'Give it a name.'
    : isRange
      ? !isPrice(lowest) || !isPrice(highest)
        ? 'Enter the lowest and the highest price.'
        : lowest >= highest
          ? 'The lowest price must be below the highest.'
          : null
      : !isPrice(fixed)
        ? 'Enter a price.'
        : null;

  const save = useMutation({
    mutationFn: () => {
      // null, because JSON drops undefined and the server would keep the old range
      const values = {
        name: name.trim(),
        isDefault,
        price: isRange ? undefined : fixed!,
        minPrice: isRange ? lowest : null,
        maxPrice: isRange ? highest : null,
      };
      return price ? pricePresets.update(price.id, values) : pricePresets.create(values);
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: savedPriceKeys.all });
      onDone();
    },
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!missing) save.mutate();
      }}
    >
      <div className="grid gap-1">
        <Label htmlFor="price-name">Name</Label>
        <Input
          id="price-name"
          value={name}
          maxLength={100}
          placeholder="Standard"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <RadioGroup value={kind} onValueChange={setKind} aria-label="Kind of price">
        <label className="flex items-center gap-2 text-sm">
          <RadioGroupItem value="fixed" /> One price
        </label>
        <label className="flex items-center gap-2 text-sm">
          <RadioGroupItem value="range" /> A random price between two
        </label>
      </RadioGroup>
      {isRange ? (
        <div className="grid grid-cols-2 gap-3">
          <div className="text-sm">
            Lowest
            <PriceField
              label="Lowest price"
              placeholder="20.00"
              cents={lowest}
              onChange={setLowest}
            />
          </div>
          <div className="text-sm">
            Highest
            <PriceField
              label="Highest price"
              placeholder="60.00"
              cents={highest}
              onChange={setHighest}
            />
          </div>
        </div>
      ) : (
        <PriceField cents={fixed} onChange={setFixed} />
      )}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={isDefault} onCheckedChange={(checked) => setDefault(checked === true)} />
        Choose this one first
      </label>
      {save.error && (
        <p role="alert" className="text-sm text-destructive">
          {errorText(save.error)}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {missing && <span className="mr-auto text-xs text-muted-foreground">{missing}</span>}
        <Button type="button" variant="outline" onClick={onDone}>
          Back
        </Button>
        <Button type="submit" disabled={missing !== null || save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
