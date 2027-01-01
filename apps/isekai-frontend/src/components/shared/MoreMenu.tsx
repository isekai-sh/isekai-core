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

import { MoreHorizontal } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

/** Either `onClick` or `to`. */
export interface MenuItem {
  label: string;
  onClick?(): void;
  to?: string;
  /** Shown under the label of an entry that cannot be used */
  disabledReason?: string;
  danger?: boolean;
}

/** The menu of a page, a row or a selection. */
export function MoreMenu({ items, label = 'More' }: { items: MenuItem[]; label?: string }) {
  const navigate = useNavigate();
  if (items.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={label}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40 max-w-72">
        {items.map((item) => (
          <DropdownMenuItem
            key={item.label}
            disabled={item.disabledReason !== undefined}
            // The reason has to stay readable
            className={cn('data-[disabled]:opacity-100', item.danger && 'text-danger')}
            onSelect={() => (item.to ? navigate(item.to) : item.onClick?.())}
          >
            <span>
              <span className={cn(item.disabledReason && 'opacity-50')}>{item.label}</span>
              {item.disabledReason && (
                <span className="block text-second text-muted-foreground">
                  {item.disabledReason}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
