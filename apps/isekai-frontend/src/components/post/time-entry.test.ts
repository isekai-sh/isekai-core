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

import { describe, expect, it } from 'vitest';
import { parseTime } from './time-entry';

describe('parseTime', () => {
  it.each([
    ['1930', '19:30'],
    ['19:30', '19:30'],
    ['930', '09:30'],
    ['7.05', '07:05'],
    [' 9 ', '09:00'],
    ['7:30 pm', '19:30'],
    ['12am', '00:00'],
    ['0:00', '00:00'],
  ])('%s is %s', (text, time) => expect(parseTime(text)).toBe(time));

  it.each(['', '24:00', '19:60', '1:5', '13pm', 'noon', '123456'])('"%s" is no time', (text) =>
    expect(parseTime(text)).toBeNull()
  );
});
