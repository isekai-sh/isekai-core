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

const WORK = {
  sales: {
    connected: 'It sets the prices on DeviantArt.',
    away: 'Waiting posts are listed when it runs again.',
    never: 'Waiting posts are listed once one runs.',
  },
  subscribers: {
    connected: 'It sends the posts to your subscribers.',
    away: 'Posts for subscribers wait until it runs again.',
    never: 'Posts for subscribers wait until one runs.',
  },
};

interface HelperNoteProps {
  helper: HelperState;
  /** What it is needed for */
  work?: keyof typeof WORK;
  /** In a form, so that following the link loses nothing */
  inNewTab?: boolean;
}

/** Whether anything will happen to what waits. The browser helper does the work. */
export function HelperNote({ helper, work = 'sales', inNewTab }: HelperNoteProps) {
  const text = WORK[work];
  const isConnected = helper.state === 'connected';
  return (
    <p className={cn('text-sm', isConnected ? 'text-muted-foreground' : 'text-warning')}>
      {isConnected ? (
        `Your browser helper is connected. ${text.connected}`
      ) : (
        <>
          {helper.lastSeenAt ? (
            <>
              Your browser helper was last seen <TimeText at={helper.lastSeenAt} isInText />.{' '}
              {text.away}
            </>
          ) : (
            `No browser helper has connected yet. ${text.never}`
          )}{' '}
          <Link
            to="/settings/connections"
            target={inNewTab ? '_blank' : undefined}
            className="underline underline-offset-4"
          >
            How to set it up
          </Link>
        </>
      )}
    </p>
  );
}
