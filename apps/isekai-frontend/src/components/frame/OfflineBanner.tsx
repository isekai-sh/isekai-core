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

import { CloudOff } from 'lucide-react';
import { useCounts } from '@/hooks/useCounts';
import { ApiError } from '@/lib/request';

/** Whether the server itself does not answer. Asked every 10 seconds, so this ends by itself. */
export function useIsServerAway(): boolean {
  const { error } = useCounts();
  return (
    error instanceof ApiError && (error.status === 0 || error.status === 408 || error.status >= 502)
  );
}

/** On every page while the server does not answer, for example during an update. */
export function OfflineBanner() {
  return (
    <div role="status" className="border-b border-warning/40 bg-warning/10">
      <div className="mx-auto flex max-w-[1200px] items-center gap-3 px-4 py-3 lg:px-6">
        <CloudOff aria-hidden="true" className="h-5 w-5 shrink-0 text-warning" />
        <p>
          <span className="font-medium">Isekai is not answering.</span>{' '}
          <span className="text-muted-foreground">
            What you see may be old. This page goes on by itself when the server is back.
          </span>
        </p>
      </div>
    </div>
  );
}
