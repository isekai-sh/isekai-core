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

import type { Lasts } from '@isekai/shared/api';
import { dayText } from '@isekai/shared/post-text';
import { useNow } from '@/hooks/useNow';
import { serverTimeZone } from '@/lib/timezone';

const number = (value: number) => value.toLocaleString('en-US');

/** How long the Ready images last at the pace of the automations. Nothing if none is on. */
export function LastsText({ lasts }: { lasts: Lasts | null }) {
  const now = useNow();
  if (!lasts) return null;
  const { left, perDay, until } = lasts;
  if (left === 0) {
    return <span className="text-warning">No Ready images are left for your automations.</span>;
  }
  const pace = perDay < 1 ? 'less than 1 a day' : `about ${number(Math.round(perDay))} a day`;
  const day = until && dayText(new Date(until), serverTimeZone(), now, true);
  return (
    <span>
      Ready images last{' '}
      <span className="font-medium">{day ? `until ${day}` : 'more than 60 days'}</span>{' '}
      <span className="text-muted-foreground">
        ({number(left)} left, {pace})
      </span>
    </span>
  );
}
