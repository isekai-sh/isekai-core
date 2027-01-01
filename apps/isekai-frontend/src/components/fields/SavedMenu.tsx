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
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { Template } from '@isekai/shared';
import { ChevronDown } from 'lucide-react';
import { ErrorState } from '@/components/ErrorState';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { templates } from '@/lib/api/saved';
import { savedTextKeys } from '@/lib/query-keys';

const KINDS = {
  tag: { label: 'Saved tags', key: savedTextKeys.tags },
  description: { label: 'Saved descriptions', key: savedTextKeys.descriptions },
} as const;

export function savedTextOf({ content }: Template): string {
  if ('tags' in content) return content.tags.join(', ');
  return content.text;
}

/** The saved tags or descriptions, to put one into a field. */
export function SavedMenu({
  kind,
  onPick,
}: {
  kind: keyof typeof KINDS;
  onPick(saved: Template): void;
}) {
  const [open, setOpen] = useState(false);
  const { label, key } = KINDS[kind];
  const { data, error, refetch } = useQuery({
    queryKey: key,
    queryFn: () => templates.list(kind),
    enabled: open,
  });
  const name = label.toLowerCase();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="min-h-9">
          {label}
          <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="max-h-72 w-72 overflow-y-auto p-2" align="start">
        {!data ? (
          error ? (
            <ErrorState
              compact
              title={`${label} could not be loaded`}
              error={error}
              onRetry={refetch}
            />
          ) : (
            <p className="p-2 text-sm text-muted-foreground">Loading...</p>
          )
        ) : data.templates.length === 0 ? (
          <p className="p-2 text-sm text-muted-foreground">
            No {name} yet. Add them in{' '}
            <Link to="/settings/saved" className="underline">
              Settings, Saved text
            </Link>
            .
          </p>
        ) : (
          <ul aria-label={label}>
            {data.templates.map((saved) => (
              <li key={saved.id}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(saved);
                    setOpen(false);
                  }}
                  className="min-h-11 w-full rounded-md p-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="block font-medium">{saved.name}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {savedTextOf(saved)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
