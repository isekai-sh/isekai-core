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
import {
  formatJitterSeconds,
  formatServerDate,
  formatServerDateTime,
  formatServerTime,
  fromInputValues,
  serverZoneName,
  setServerTimeZone,
  toInputValues,
} from './timezone';

describe('server time, in a browser in another zone', () => {
  beforeEach(() => setServerTimeZone('Asia/Jakarta'));
  afterEach(() => setServerTimeZone('UTC'));

  it('is what times are shown in', () => {
    expect(new Date().getTimezoneOffset()).not.toBe(-420);
    const time = `${new Date().getFullYear()}-06-01T17:30:00Z`;
    expect(formatServerDateTime(time)).toMatch(/^[A-Z][a-z]{2} 2 Jun, 00:30 WIB$/);
    expect(formatServerDate(time)).toMatch(/ 2 Jun$/);
    expect(formatServerTime(time)).toBe('00:30 WIB');
    expect(serverZoneName()).toBe('WIB');
  });

  it('is what times are entered in', () => {
    const time = fromInputValues('2027-01-02', '00:30');
    expect(time.toISOString()).toBe('2027-01-01T17:30:00.000Z');
    expect(toInputValues(time)).toEqual({ date: '2027-01-02', time: '00:30' });
  });
});

describe('formatJitterSeconds', () => {
  describe('zero seconds', () => {
    it('should return 0s for zero', () => {
      expect(formatJitterSeconds(0)).toBe('0s');
    });
  });

  describe('seconds only', () => {
    it('should format seconds without minutes', () => {
      expect(formatJitterSeconds(30)).toBe('30s');
      expect(formatJitterSeconds(59)).toBe('59s');
      expect(formatJitterSeconds(1)).toBe('1s');
    });
  });

  describe('minutes only', () => {
    it('should format whole minutes', () => {
      expect(formatJitterSeconds(60)).toBe('1m');
      expect(formatJitterSeconds(120)).toBe('2m');
      expect(formatJitterSeconds(300)).toBe('5m');
    });
  });

  describe('minutes and seconds', () => {
    it('should format mixed durations', () => {
      expect(formatJitterSeconds(90)).toBe('1m 30s');
      expect(formatJitterSeconds(125)).toBe('2m 5s');
      expect(formatJitterSeconds(185)).toBe('3m 5s');
    });
  });
});
