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

/** New times for posts that should have gone out while posting was paused. No imports. */

const MINUTE = 60_000;
/** Time to look at what will go out, and to pause again. */
const START_AFTER_MS = 5 * MINUTE;
export const MIN_GAP_MS = 30 * MINUTE;
/** With something planned every few minutes no gap is free, so the search for one ends here. */
const MAX_SEARCH_MS = 6 * 60 * MINUTE;

/**
 * Nothing goes out at once: the first post 5 minutes after `resumeAt`, the others with the gaps
 * they had before, at least 30 minutes apart and as far from everything else that goes out.
 *
 * @param held the old times, in order
 * @param taken times of other posts and planned runs
 * @returns a new time for each of `held`, in the same order
 */
export function resumeTimes(held: readonly Date[], taken: readonly Date[], resumeAt: Date): Date[] {
  const others = taken.map(Number).sort((a, b) => a - b);
  const freeFrom = (start: number): number => {
    let time = start;
    for (const other of others) {
      if (other <= time - MIN_GAP_MS) continue;
      if (other >= time + MIN_GAP_MS) break;
      time = other + MIN_GAP_MS;
      if (time > start + MAX_SEARCH_MS) return start;
    }
    return time;
  };

  const result: Date[] = [];
  let earliest = Math.floor(resumeAt.getTime() / MINUTE) * MINUTE + START_AFTER_MS;
  held.forEach((old, index) => {
    if (index > 0) {
      const gap = Math.max(MIN_GAP_MS, Number(old) - Number(held[index - 1]));
      earliest = Number(result[index - 1]) + gap;
    }
    result.push(new Date(freeFrom(earliest)));
  });
  return result;
}
