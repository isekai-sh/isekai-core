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
import { errorText } from '@/lib/request';

/** One line above a page that shows what it loaded before, because a refresh failed. */
export function RefreshFailed({ error, onRetry }: { error: unknown; onRetry(): unknown }) {
  if (!error) return null;
  return (
    <div
      role="status"
      className="mb-4 flex items-center gap-3 rounded-lg border border-warning/50 py-1 pl-4 pr-1"
    >
      <p className="mr-auto text-second">
        <span className="text-warning">This may be out of date.</span> {errorText(error)}
      </p>
      <Button size="sm" variant="ghost" onClick={() => void onRetry()}>
        Retry
      </Button>
    </div>
  );
}
