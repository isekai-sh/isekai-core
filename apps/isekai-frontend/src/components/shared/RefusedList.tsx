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
import type { RefusedPost } from '@isekai/shared/api';
import { Button } from '@/components/ui/button';

const MAX_TITLES = 20;

/** The posts of an action that stayed as they were, and why. Stays until it is closed. */
export function RefusedList({ refused, onClose }: { refused: RefusedPost[]; onClose(): void }) {
  if (refused.length === 0) return null;
  const byReason = new Map<string, RefusedPost[]>();
  for (const post of refused) {
    byReason.set(post.reason, [...(byReason.get(post.reason) ?? []), post]);
  }
  return (
    <div role="alert" className="relative my-4 rounded-lg border border-danger p-4 pr-14">
      <p className="font-medium">
        {refused.length === 1 ? '1 post was' : `${refused.length} posts were`} not changed
      </p>
      <Button
        variant="ghost"
        size="icon"
        onClick={onClose}
        aria-label="Close this list"
        className="absolute right-2 top-2"
      >
        <X />
      </Button>
      <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto">
        {[...byReason].map(([reason, posts]) => {
          // Without an answer of the server some titles are not known
          const titles = posts.flatMap(({ title }) => title ?? []).slice(0, MAX_TITLES);
          const rest = posts.length - titles.length;
          return (
            <li key={reason} className="[overflow-wrap:anywhere]">
              <span className="text-danger">{reason}</span>
              {titles.length > 0 && (
                <span className="block text-second text-muted-foreground">
                  {titles.join(', ')}
                  {rest > 0 && ` and ${rest} more`}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
