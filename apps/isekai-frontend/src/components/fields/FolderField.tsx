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
import { ChevronDown } from 'lucide-react';
import { ErrorState } from '@/components/ErrorState';
import { useFolders } from '@/components/galleries/useFolders';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

interface FolderFieldProps {
  /** Ids of folders on DeviantArt */
  value: string[];
  onChange(value: string[]): void;
}

/** Chooses folders. Every tick counts at once; there is nothing to confirm here. */
export function FolderField({ value, onChange }: FolderFieldProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const { data, error, isPending, refetch } = useFolders();

  const chosen = data?.filter((folder) => value.includes(folder.folderid)) ?? [];
  const label =
    value.length === 0
      ? 'Choose folders'
      : value.length === 1
        ? (chosen[0]?.name ?? '1 folder')
        : `${value.length} folders`;
  const words = search.trim().toLowerCase();
  const shown = data?.filter((folder) => folder.name.toLowerCase().includes(words));

  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((other) => other !== id) : [...value, id]);

  return (
    // Modal, so that the list also scrolls inside a window
    <Popover
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="max-w-full">
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-2 p-2" align="start">
        {isPending ? (
          <p role="status" className="p-2 text-sm text-muted-foreground">
            Loading folders…
          </p>
        ) : !data ? (
          <ErrorState compact title="Folders could not be loaded" error={error} onRetry={refetch} />
        ) : data.length === 0 ? (
          <p className="p-2 text-sm text-muted-foreground">
            You have no folders yet. Make one under Folders.
          </p>
        ) : (
          <>
            <Input
              type="search"
              aria-label="Search folders"
              placeholder="Search folders"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <ul className="max-h-60 overflow-y-auto">
              {shown!.map((folder) => (
                <li key={folder.folderid}>
                  <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-2 text-sm hover:bg-accent">
                    <Checkbox
                      checked={value.includes(folder.folderid)}
                      onCheckedChange={() => toggle(folder.folderid)}
                    />
                    <span className="truncate">{folder.name}</span>
                  </label>
                </li>
              ))}
              {shown!.length === 0 && (
                <li className="p-2 text-sm text-muted-foreground">No folder matches.</li>
              )}
            </ul>
          </>
        )}
        <div className="flex justify-between border-t pt-2">
          <Button
            type="button"
            variant="ghost"
            disabled={value.length === 0}
            onClick={() => onChange([])}
          >
            Clear
          </Button>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
