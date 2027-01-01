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

import { Link } from 'react-router-dom';
import type { HelperState } from '@isekai/shared/api';
import { TimeText } from '@/components/shared/TimeText';
import { cn } from '@/lib/utils';

/** Whether anything will happen to what waits. The browser helper does the listing. */
export function HelperNote({ helper }: { helper: HelperState }) {
  const isConnected = helper.state === 'connected';
  return (
    <p className={cn('text-sm', isConnected ? 'text-muted-foreground' : 'text-warning')}>
      {isConnected ? (
        'Your browser helper is connected. It sets the prices on DeviantArt.'
      ) : (
        <>
          {helper.lastSeenAt ? (
            <>
              Your browser helper was last seen <TimeText at={helper.lastSeenAt} />. Waiting posts
              are listed when it runs again.
            </>
          ) : (
            'No browser helper has connected yet. Waiting posts are listed once one runs.'
          )}{' '}
          <Link to="/settings/connections" className="underline underline-offset-4">
            How to set it up
          </Link>
        </>
      )}
    </p>
  );
}
