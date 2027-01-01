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

import type { RefusedPost } from '@isekai/shared/api';
import { Button } from '@/components/ui/button';

/** The posts of an action that stayed as they were, and why. Stays until it is closed. */
export function RefusedList({ refused, onClose }: { refused: RefusedPost[]; onClose(): void }) {
  if (refused.length === 0) return null;
  return (
    <div role="alert" className="my-3 rounded-lg border border-destructive p-4 text-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">
          {refused.length === 1 ? '1 post was' : `${refused.length} posts were`} not changed
        </p>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      <ul className="max-h-60 overflow-y-auto">
        {refused.map(({ id, title, reason }) => (
          <li key={id} className="[overflow-wrap:anywhere]">
            {title ?? 'A post'}: {reason}
          </li>
        ))}
      </ul>
    </div>
  );
}
