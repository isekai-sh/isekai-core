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
import { spreadDay, spreadPosts } from './spread.js';

const ZONE = 'Asia/Jakarta';
const times = (count: number) => spreadDay(count).map(({ time }) => time);

describe('spreadDay', () => {
  it('puts up to 12 a day in the middle of equal parts from 08:00 to 23:00', () => {
    expect(times(1)).toEqual(['15:30']);
    expect(times(2)).toEqual(['11:45', '19:15']);
    expect(times(3)).toEqual(['10:30', '15:30', '20:30']);
    expect(times(12).at(0)).toBe('08:40');
    expect(times(12).at(-1)).toBe('22:25');
  });

  it('goes around the clock above that, and always adds up', () => {
    expect(times(50)).toEqual(
      Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:30`)
    );
    for (let count = 1; count <= 100; count++) {
      const day = spreadDay(count);
      expect(day.reduce((total, { posts }) => total + posts, 0)).toBe(count);
      expect(new Set(times(count)).size).toBe(Math.min(count, 24));
      const sizes = day.map(({ posts }) => posts);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }
  });

  it('has no times for a number that makes no sense', () => {
    for (const count of [0, -1, 1.5, NaN]) expect(spreadDay(count)).toEqual([]);
  });
});

describe('spreadPosts', () => {
  const now = new Date('2027-01-01T04:00:00Z'); // Friday, 11:00 WIB
  const spread = (count: number, clock: string[], days = [] as never[], taken: string[] = []) =>
    spreadPosts(
      count,
      clock,
      days,
      now,
      taken.map((at) => new Date(at)),
      ZONE
    ).map((at) => at.toISOString());

  it('fills the times of each day in server time, from now on', () => {
    expect(spread(4, ['20:30', '10:30', '15:30'])).toEqual([
      '2027-01-01T08:30:00.000Z',
      '2027-01-01T13:30:00.000Z',
      '2027-01-02T03:30:00.000Z',
      '2027-01-02T08:30:00.000Z',
    ]);
  });

  it('uses only the chosen days', () => {
    expect(spread(2, ['09:00'], ['monday', 'friday'] as never[])).toEqual([
      '2027-01-04T02:00:00.000Z',
      '2027-01-08T02:00:00.000Z',
    ]);
  });

  it('skips minutes that already have a post', () => {
    expect(spread(2, ['15:30', '20:30'], [], ['2027-01-01T08:30:40Z'])).toEqual([
      '2027-01-01T13:30:00.000Z',
      '2027-01-02T08:30:00.000Z',
    ]);
  });

  it('never gives two posts one moment when the clock changes', () => {
    // 02:30 does not exist on that day and becomes 03:30
    const result = spreadPosts(
      3,
      ['02:30', '03:30'],
      [],
      new Date('2027-03-14T05:00:00Z'),
      [],
      'America/New_York'
    );
    expect(new Set(result.map(Number)).size).toBe(3);
  });

  it('gives up without a valid time or day', () => {
    expect(spread(3, ['25:00', 'noon'])).toEqual([]);
    expect(spread(3, ['09:00'], ['someday'] as never[])).toEqual([]);
    expect(spread(0, ['09:00'])).toEqual([]);
  });
});
