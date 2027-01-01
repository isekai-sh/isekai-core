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

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatNextRun } from './automation-utils';
import { setServerTimeZone } from './timezone';

describe('formatNextRun', () => {
  const now = new Date(`${new Date().getFullYear()}-06-01T08:00:00Z`); // 15:00 WIB
  const after = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

  beforeEach(() => setServerTimeZone('Asia/Jakarta'));
  afterEach(() => setServerTimeZone('UTC'));

  it('says so when nothing is planned', () => {
    expect(formatNextRun(null)).toBe('Not scheduled');
    expect(formatNextRun(undefined)).toBe('Not scheduled');
  });

  it.each([
    [0, '1 Jun, 15:00 WIB (in a moment)'],
    [45, '1 Jun, 15:45 WIB (in 45 min)'],
    [180, '1 Jun, 18:00 WIB (in 3h)'],
    [190, '1 Jun, 18:10 WIB (in 3h 10min)'],
    [24 * 60, '2 Jun, 15:00 WIB (in 1 day)'],
    [3 * 24 * 60, '4 Jun, 15:00 WIB (in 3 days)'],
    [10 * 24 * 60, '11 Jun, 15:00 WIB'],
  ])('shows server time and how long it takes (%i minutes)', (minutes, text) => {
    expect(formatNextRun(after(minutes), now).replace(/^\w+ /, '')).toBe(text);
  });
});
