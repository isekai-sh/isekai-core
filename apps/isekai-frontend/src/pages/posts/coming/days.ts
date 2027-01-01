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

import type { ComingItem, ComingRun } from '@isekai/shared/api';
import { toInputValues } from '@/lib/timezone';

/** More runs of one automation on a day than this become one row. */
const MAX_SINGLE_RUNS = 3;

/** Runs of one automation on one day, shown as one row until it is opened */
export interface RunGroup {
  type: 'runs';
  /** The same for the same day and automation, so an open group stays open */
  key: string;
  runs: ComingRun[];
}
export type Entry = ComingItem | RunGroup;

export interface Day {
  /** "2027-01-01" on the server */
  day: string;
  /** A moment on that day */
  at: string;
  posts: number;
  entries: Entry[];
}

/** When it will really go out. While posting is paused that is later than planned. */
export const timeOf = (item: ComingItem): string =>
  (item.type === 'post' && item.post.expectedAt) || item.at;

/** A planned time that passes without a post, because posting is paused then. */
export const isSkipped = (item: ComingItem): boolean =>
  item.type === 'run' && item.blocked?.reason === 'paused';

/** What goes out, next first. Times that are skipped are left out. */
export const goingOut = (items: readonly ComingItem[]): ComingItem[] =>
  items
    .filter((item) => !isSkipped(item))
    .sort((a, b) => Date.parse(timeOf(a)) - Date.parse(timeOf(b)));

/** How many posts a run will make. One that cannot post makes none. */
export function postsOf({ wanted, available, blocked }: ComingRun): number {
  if (blocked && blocked.reason !== 'no_images') return 0;
  return Math.min(wanted, available);
}

/** Days of the server with everything that goes out, in order. */
export function groupByDay(items: readonly ComingItem[]): Day[] {
  const byDay = new Map<string, ComingItem[]>();
  for (const item of goingOut(items)) {
    const { date } = toInputValues(new Date(timeOf(item)));
    byDay.set(date, [...(byDay.get(date) ?? []), item]);
  }
  return [...byDay].map(([day, ofDay]) => ({
    day,
    at: timeOf(ofDay[0]),
    posts: ofDay.reduce((sum, item) => sum + (item.type === 'post' ? 1 : postsOf(item)), 0),
    entries: fold(day, ofDay),
  }));
}

/** A group takes the place of its first run. */
function fold(day: string, items: ComingItem[]): Entry[] {
  const runs = new Map<string, ComingRun[]>();
  for (const item of items) {
    if (item.type !== 'run') continue;
    runs.set(item.automation.id, [...(runs.get(item.automation.id) ?? []), item]);
  }
  return items.flatMap((item): Entry[] => {
    if (item.type === 'post') return [item];
    const same = runs.get(item.automation.id)!;
    if (same.length <= MAX_SINGLE_RUNS) return [item];
    if (item !== same[0]) return [];
    return [{ type: 'runs', key: `${day}-${item.automation.id}`, runs: same }];
  });
}

/** "2027-01-15" after "2027-01-14" */
export function dayAfter(day: string, days = 1): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}
