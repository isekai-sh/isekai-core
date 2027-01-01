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

import { RefusedList } from '@/components/shared/RefusedList';
import type { PostActions } from '@/hooks/usePostActions';

/** How far a large selection is, and the posts that stayed as they were. */
export function ActionNotes({ actions }: { actions: PostActions }) {
  const { progress, refused, clearRefused } = actions;
  return (
    <>
      {progress && (
        <p role="status" className="my-3 text-sm tabular-nums">
          {progress.done.toLocaleString('en-US')} of {progress.total.toLocaleString('en-US')} done
        </p>
      )}
      <RefusedList refused={refused} onClose={clearRefused} />
    </>
  );
}
