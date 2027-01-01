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

/**
 * Spreading posts over the day and over days. No imports besides the schedule, so the frontend
 * uses it too.
 */
import type { Weekday } from './api/common.js';
import { fromZoned, toZoned, WEEKDAYS } from './schedule.js';

/** A time of the day and how many posts go out then. */
export interface SpreadTime {
  /** "HH:mm" */
  time: string;
  posts: number;
}

const DAY_MINUTES = 24 * 60;
/** Up to this many a day go out between 08:00 and 23:00, one at a time. */
const MAX_BY_DAY = 12;
const BY_DAY = { start: 8 * 60, length: 15 * 60 };
const AROUND_THE_CLOCK = { start: 0, length: DAY_MINUTES };
const MAX_TIMES = 24;

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * The times for `count` posts a day. The day is cut into equal parts with a time in the middle of
 * each, rounded to 5 minutes. The release migration does the same in SQL, and a test compares them.
 */
export function spreadDay(count: number): SpreadTime[] {
  if (!Number.isInteger(count) || count < 1) return [];
  const { start, length } = count <= MAX_BY_DAY ? BY_DAY : AROUND_THE_CLOCK;
  const parts = Math.min(count, MAX_TIMES);
  return Array.from({ length: parts }, (_, index) => {
    // In whole numbers, so that SQL rounds the same way
    const middle = 2 * parts * start + length * (2 * index + 1);
    const minutes = Math.floor((middle + 5 * parts) / (10 * parts)) * 5;
    return {
      time: `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`,
      posts: Math.floor(((index + 1) * count) / parts) - Math.floor((index * count) / parts),
    };
  });
}

/**
 * When each of `count` posts goes out: one at each of the times, on the days, in order.
 *
 * @param times "HH:mm" in the timezone, in any order
 * @param days empty means every day
 * @param from the first moment that counts: now, or the start of a later day
 * @param taken minutes that already have a post and are skipped
 * @returns fewer than `count` only if there are no valid times
 */
export function spreadPosts(
  count: number,
  times: readonly string[],
  days: readonly Weekday[],
  from: Date,
  taken: readonly Date[],
  timeZone: string
): Date[] {
  const clocks = [...new Set(times)]
    .map((time) => /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time))
    .filter((match) => match !== null)
    .map((match) => ({ hour: Number(match[1]), minute: Number(match[2]) }))
    .sort((a, b) => a.hour - b.hour || a.minute - b.minute);
  const weekdays = WEEKDAYS.filter((day) => days.length === 0 || days.includes(day));
  if (clocks.length === 0 || weekdays.length === 0) return [];

  const minuteOf = (date: Date) => Math.floor(date.getTime() / 60_000);
  const used = new Set(taken.map(minuteOf));
  const first = toZoned(from, timeZone);
  const result: Date[] = [];
  for (let offset = 0; result.length < count; offset++) {
    const day = { year: first.year, month: first.month, day: first.day + offset };
    const weekday = WEEKDAYS[new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay()];
    if (!weekdays.includes(weekday)) continue;
    for (const clock of clocks) {
      const at = fromZoned({ ...day, ...clock }, timeZone);
      // A clock change can turn two times of a day into the same moment
      if (at < from || used.has(minuteOf(at)) || result.length === count) continue;
      used.add(minuteOf(at));
      result.push(at);
    }
  }
  return result;
}
