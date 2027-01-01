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

import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAnnounceSelection } from '@/hooks/useTouchSelect';
import { MoreMenu } from './MoreMenu';

export interface SelectionAction {
  label: string;
  onClick(): void;
  disabledReason?: string;
  danger?: boolean;
}

interface SelectionBarProps {
  /** Also those that are not loaded */
  count: number;
  total?: number;
  onSelectAll?(): void;
  onClear(): void;
  /** The first 3 are buttons, the rest is under More */
  actions: SelectionAction[];
}

/**
 * What can be done with the chosen posts. Nothing while none is chosen. Put it after the list: it
 * stays at the bottom of the window and never covers the last row.
 */
export function SelectionBar({ count, total, onSelectAll, onClear, actions }: SelectionBarProps) {
  useAnnounceSelection(count > 0);
  if (count === 0) return null;
  const shown = actions.slice(0, 3);
  const reasons = [...new Set(shown.flatMap(({ disabledReason }) => disabledReason ?? []))];
  return (
    <div
      role="toolbar"
      aria-label="Selection"
      data-bottom-bar="page"
      className="sticky bottom-[calc(4.5rem+var(--upload-bar,0px)+env(safe-area-inset-bottom))] z-30 mt-4 rounded-lg border border-input bg-popover p-2 lg:bottom-[calc(1rem+var(--upload-bar,0px))]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-1 items-center gap-2">
          <Button variant="ghost" size="icon" onClick={onClear} aria-label="Clear the selection">
            <X />
          </Button>
          <span className="whitespace-nowrap font-medium tabular-nums" aria-live="polite">
            {count.toLocaleString('en-US')} selected
          </span>
          {onSelectAll && total !== undefined && total > count && (
            <Button variant="ghost" onClick={onSelectAll} className="px-2 text-muted-foreground">
              Select all {total.toLocaleString('en-US')}
            </Button>
          )}
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          {shown.map((action, index) => (
            <Button
              key={action.label}
              variant={action.danger ? 'destructive' : index === 0 ? 'default' : 'outline'}
              disabled={action.disabledReason !== undefined}
              onClick={action.onClick}
              className="min-w-0 flex-1 px-3 sm:flex-none sm:px-4"
            >
              {action.label}
            </Button>
          ))}
          <MoreMenu items={actions.slice(3)} label="More for the selection" />
        </div>
      </div>
      {reasons.length > 0 && (
        <p className="px-2 pt-2 text-second text-muted-foreground">{reasons.join(' ')}</p>
      )}
    </div>
  );
}
