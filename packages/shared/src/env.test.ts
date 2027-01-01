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
import { parseBoolean, serverTimeZone } from './env.js';

describe('parseBoolean', () => {
  it.each(['true', 'TRUE', ' True ', '1', ' 1 '])('reads %j as true', (raw) => {
    expect(parseBoolean('FLAG', raw)).toBe(true);
  });

  it.each(['false', 'FALSE', ' False ', '0'])('reads %j as false', (raw) => {
    expect(parseBoolean('FLAG', raw)).toBe(false);
  });

  it.each([undefined, '', '   '])('leaves %j to the default', (raw) => {
    expect(parseBoolean('FLAG', raw)).toBeUndefined();
  });

  it.each(['yes', 'no', 'off', '2', 'false # note'])('refuses %j and names the setting', (raw) => {
    expect(() => parseBoolean('FLAG', raw)).toThrow('FLAG must be true, false, 1 or 0');
  });
});

describe('serverTimeZone', () => {
  it('is UTC by default', () => {
    expect(serverTimeZone('')).toBe('UTC');
    expect(serverTimeZone('  ')).toBe('UTC');
  });

  it('accepts a zone name and refuses anything else, naming the setting', () => {
    expect(serverTimeZone(' Asia/Jakarta ')).toBe('Asia/Jakarta');
    expect(() => serverTimeZone('Asia/Jakata')).toThrow(
      'TZ must be a timezone name such as Asia/Jakarta or UTC (got "Asia/Jakata")'
    );
    expect(() => serverTimeZone('+07:00')).toThrow('TZ must be a timezone name');
  });
});
