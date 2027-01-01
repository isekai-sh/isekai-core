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

import { beforeAll, describe, expect, it } from 'vitest';
import { setServerTimeZone } from '@/lib/timezone';
import { logClock } from './run-words';

describe('the time of a log line', () => {
  beforeAll(() => setServerTimeZone('Asia/Jakarta'));

  it('is server time when the moment is known', () => {
    expect(logClock('2027-01-01T11:30:07.000Z')).toBe('18:30:07');
    expect(logClock('2027-01-01T11:30:07+00:00')).toBe('18:30:07');
  });

  it('stays as written when it names no zone', () => {
    expect(logClock('2027-01-01T11:30:07.123456')).toBe('11:30:07');
    expect(logClock(null)).toBe('--:--:--');
  });
});
