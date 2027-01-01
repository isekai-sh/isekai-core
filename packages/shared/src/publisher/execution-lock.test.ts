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
import { isBeingPublished, notBeingPublished } from './execution-lock.js';

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

describe('execution lock', () => {
  it.each([
    [null, null, false],
    ['worker', ago(1), true],
    ['worker', ago(29), true],
    ['worker', ago(31), false],
    ['worker', null, true],
  ])('lock %s from %s: being published is %s', (executionLockId, executionLockedAt, expected) => {
    expect(isBeingPublished({ executionLockId, executionLockedAt })).toBe(expected);
  });

  it('uses the same limit in the database filter', () => {
    const [, stale] = notBeingPublished().OR as [unknown, { executionLockedAt: { lt: Date } }];
    expect(Math.round((Date.now() - stale.executionLockedAt.lt.getTime()) / 60_000)).toBe(30);
  });
});
