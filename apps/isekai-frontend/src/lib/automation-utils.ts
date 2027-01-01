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

import { formatServerDateTime } from '@/lib/timezone';

/** How long until a time: "in 5 min", "in 3h 10min", "in 2 days". Empty beyond a week. */
function timeUntil(date: Date, now: Date): string {
  const minutes = Math.ceil((date.getTime() - now.getTime()) / 60_000);
  if (minutes <= 1) return 'in a moment';
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `in ${hours}h ${minutes % 60}min` : `in ${hours}h`;
  const days = Math.floor(hours / 24);
  if (days <= 7) return days === 1 ? 'in 1 day' : `in ${days} days`;
  return '';
}

/** A next run from the server: "Fri 1 Jan, 18:00 WIB (in 3h)". Null means that nothing runs. */
export function formatNextRun(nextRunAt: string | null | undefined, now = new Date()): string {
  if (!nextRunAt) return 'Not scheduled';
  const until = timeUntil(new Date(nextRunAt), now);
  return formatServerDateTime(nextRunAt) + (until && ` (${until})`);
}
