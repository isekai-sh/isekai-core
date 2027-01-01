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

import { expect, it, vi } from 'vitest';

vi.mock('../db/index.js', () => ({ prisma: {} }));
import { helperState } from './helper-state.js';

const now = new Date('2027-01-01T12:00:00Z');
const ago = (minutes: number) => helperState(new Date(now.getTime() - minutes * 60_000), now).state;

it('tells a running browser helper from one that is away, silent or was never seen', () => {
  expect(ago(0)).toBe('connected');
  expect(ago(15)).toBe('connected');
  expect(ago(16)).toBe('away');
  expect(ago(24 * 60)).toBe('away');
  expect(ago(24 * 60 + 1)).toBe('silent');
  expect(helperState(null, now)).toEqual({ state: 'never', lastSeenAt: null });
});
