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

import { useCallback, useSyncExternalStore } from 'react';

interface Clock {
  now: Date;
  listeners: Set<() => void>;
  timer?: ReturnType<typeof setTimeout>;
}
/** One timer for all times on the page, so that they also change together */
const clocks = new Map<number, Clock>();

function clockOf(intervalMs: number): Clock {
  let clock = clocks.get(intervalMs);
  if (!clock) clocks.set(intervalMs, (clock = { now: new Date(), listeners: new Set() }));
  return clock;
}

/** Ticks on whole steps, so "Going out now" starts with the minute. */
function start(clock: Clock, intervalMs: number): void {
  const wait = intervalMs - (Date.now() % intervalMs);
  clock.timer = setTimeout(() => {
    clock.now = new Date();
    start(clock, intervalMs);
    for (const listener of clock.listeners) listener();
  }, wait);
}

/** The time, renewed every so often, so that "in 2 h" and "late" stay true. */
export function useNow(intervalMs = 30_000): Date {
  const clock = clockOf(intervalMs);
  // The clock stands still while nothing shows it
  if (clock.listeners.size === 0) {
    const age = Date.now() - clock.now.getTime();
    if (age >= 1_000 || age < 0) clock.now = new Date();
  }
  const subscribe = useCallback(
    (listener: () => void) => {
      clock.listeners.add(listener);
      if (clock.listeners.size === 1) start(clock, intervalMs);
      return () => {
        clock.listeners.delete(listener);
        if (clock.listeners.size === 0) clearTimeout(clock.timer);
      };
    },
    [clock, intervalMs]
  );
  return useSyncExternalStore(subscribe, () => clock.now);
}
