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
import { accountInAddress, addressOf } from './account-address';

describe('the account in an address', () => {
  it.each([
    ['/@mira/posts', 'mira'],
    ['/@mira', 'mira'],
    ['/login', null],
    ['/draft/@mira', null],
    ['/@/posts', null],
    ['/@%', null],
  ])('%s: %s', (pathname, name) => expect(accountInAddress(pathname)).toBe(name));

  it('keeps a name with special letters', () => {
    expect(accountInAddress(addressOf('a/b ü'))).toBe('a/b ü');
  });
});
