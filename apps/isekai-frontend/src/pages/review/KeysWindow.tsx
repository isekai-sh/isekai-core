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

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const KEYS: [string, string][] = [
  ['→ or A', 'Approve this image'],
  ['← or X', 'Reject this image'],
  ['Z', 'Undo the last decision'],
  ['E', 'Show or hide title, tags and description'],
  ['G', 'Change between one image and the grid'],
  ['[', 'Show or hide the names in the menu'],
  ['Arrows', 'Grid: move to another image'],
  ['X', 'Grid: mark to reject, or unmark'],
  ['A', 'Grid: approve this image'],
  ['Space', 'Grid: look closer'],
  ['Shift + arrows', 'Grid: mark everything on the way'],
  ['Enter', 'Grid: approve and reject the whole set'],
  ['?', 'Show these keys'],
];

export function KeysWindow({ onClose }: { onClose(): void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Keys in Review</DialogTitle>
          <DialogDescription>They do nothing while you type.</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {KEYS.map(([key, text]) => (
            <div key={key} className="contents">
              <dt className="font-medium">{key}</dt>
              <dd className="text-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
