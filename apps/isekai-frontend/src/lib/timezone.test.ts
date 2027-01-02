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
  formatServerDate,
  formatServerDateTime,
  formatServerTime,
  fromInputValues,
  parseClock,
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
    expect(formatServerDateTime(time)).toMatch(/^[A-Z][a-z]{2} 2 Jun, 00:30 GMT\+7$/);
    expect(formatServerDate(time)).toMatch(/ 2 Jun$/);
    expect(formatServerTime(time)).toBe('00:30 GMT+7');
    expect(serverZoneName()).toBe('GMT+7');
  });

  it('is what times are entered in', () => {
    const time = fromInputValues('2027-01-02', '00:30');
    expect(time.toISOString()).toBe('2027-01-01T17:30:00.000Z');
    expect(toInputValues(time)).toEqual({ date: '2027-01-02', time: '00:30' });
  });
});

describe('a typed time', () => {
  it.each([
    ['1930', '19:30'],
    ['19:30', '19:30'],
    ['19.30', '19:30'],
    ['905', '09:05'],
    ['9', '09:00'],
    ['0000', '00:00'],
    [' 7:05 ', '07:05'],
    ['7:30 pm', '19:30'],
    ['12am', '00:00'],
    ['12 p.m.', '12:00'],
  ])('%s is %s', (typed, time) => expect(parseClock(typed)).toBe(time));

  it.each(['', '24:00', '1960', '7:5', 'noon', '19:30:00', '-1', '13pm'])('%s is none', (typed) =>
    expect(parseClock(typed)).toBeNull()
  );
});
