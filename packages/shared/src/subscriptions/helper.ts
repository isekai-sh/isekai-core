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

import type { HelperState } from '../api/index.js';

const MINUTE = 60_000;
const CONNECTED_MS = 15 * MINUTE;
const AWAY_MS = 24 * 60 * MINUTE;

/** Whether the browser helper is running, from when it last asked for work. */
export function helperState(lastSeenAt: Date | null, now = new Date()): HelperState {
  if (!lastSeenAt) return { state: 'never', lastSeenAt: null };
  const age = now.getTime() - lastSeenAt.getTime();
  return {
    state: age <= CONNECTED_MS ? 'connected' : age <= AWAY_MS ? 'away' : 'silent',
    lastSeenAt: lastSeenAt.toISOString(),
  };
}
