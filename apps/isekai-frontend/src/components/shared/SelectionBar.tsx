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

import { Button } from '@/components/ui/button';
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

/** What can be done with the chosen posts. Nothing while none is chosen. */
export function SelectionBar({ count, total, onSelectAll, onClear, actions }: SelectionBarProps) {
  if (count === 0) return null;
  const shown = actions.slice(0, 3);
  return (
    <div
      role="toolbar"
      aria-label="Selection"
      className="sticky bottom-16 z-30 my-3 flex flex-wrap items-center gap-2 rounded-lg border bg-popover p-3 lg:bottom-4"
    >
      <span className="mr-auto text-sm" aria-live="polite">
        {count.toLocaleString('en-US')} selected
      </span>
      {onSelectAll && total !== undefined && total > count && (
        <Button variant="ghost" onClick={onSelectAll}>
          Select all {total.toLocaleString('en-US')}
        </Button>
      )}
      <Button variant="ghost" onClick={onClear}>
        Clear
      </Button>
      {shown.map((action, index) => (
        <span key={action.label} className="text-center">
          <Button
            variant={action.danger ? 'destructive' : index === 0 ? 'default' : 'outline'}
            disabled={action.disabledReason !== undefined}
            onClick={action.onClick}
          >
            {action.label}
          </Button>
          {action.disabledReason && (
            <span className="block text-xs text-muted-foreground">{action.disabledReason}</span>
          )}
        </span>
      ))}
      <MoreMenu items={actions.slice(3)} label="More for the selection" />
    </div>
  );
}
