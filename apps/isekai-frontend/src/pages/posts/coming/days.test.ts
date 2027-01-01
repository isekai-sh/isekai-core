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

import { beforeEach, describe, expect, it } from 'vitest';
import type { AutomationBlock, ComingItem } from '@isekai/shared/api';
import { aComingRun, aScheduledPost, FIXTURE_TIME_ZONE, inMinutes } from '@/fixtures/rows';
import { setServerTimeZone } from '@/lib/timezone';
import { dayAfter, groupByDay, postsOf } from './days';

const post = (id: string, minutes: number, expectedIn?: number): ComingItem => ({
  type: 'post',
  at: inMinutes(minutes),
  post: aScheduledPost({
    id,
    goesOutAt: inMinutes(minutes),
    expectedAt: expectedIn === undefined ? null : inMinutes(expectedIn),
  }),
});
const blocked = (reason: AutomationBlock['reason']): AutomationBlock => ({
  reason,
  text: reason,
  fix: 'resume',
});

// The fixtures start at 18:00 on 1 January in server time
beforeEach(() => setServerTimeZone(FIXTURE_TIME_ZONE));

describe('the days of Coming up', () => {
  it('start at midnight of the server', () => {
    const days = groupByDay([post('late', 359), post('early', 361)]);
    expect(days.map(({ day, posts }) => [day, posts])).toEqual([
      ['2027-01-01', 1],
      ['2027-01-02', 1],
    ]);
  });

  it('fold an automation with more than three times, in the place of its first', () => {
    const runs = [60, 120, 180, 240].map((minutes) => aComingRun({ at: inMinutes(minutes) }));
    const other = aComingRun({ at: inMinutes(90), automation: { id: 'other', name: 'Other' } });
    const [{ entries, posts }] = groupByDay([...runs, other, post('p', 30)]);
    expect(entries.map(({ type }) => type)).toEqual(['post', 'runs', 'run']);
    expect(entries[1]).toMatchObject({ runs });
    expect(posts).toBe(6);
    expect(groupByDay(runs.slice(1))[0].entries).toHaveLength(3);
  });

  it('put a post that waits where it will go out, and leave skipped times out', () => {
    const skipped = aComingRun({ at: inMinutes(60), blocked: blocked('paused') });
    const days = groupByDay([post('held', 30, 1500), skipped, post('next', 1450)]);
    expect(days).toHaveLength(1);
    expect(days[0].day).toBe('2027-01-02');
    expect(days[0].entries.map((entry) => entry.type === 'post' && entry.post.id)).toEqual([
      'next',
      'held',
    ]);
  });

  it('count only what will be posted', () => {
    expect(postsOf(aComingRun({ wanted: 5, available: 2, blocked: blocked('no_images') }))).toBe(2);
    expect(
      postsOf(aComingRun({ wanted: 5, available: 5, blocked: blocked('helper_silent') }))
    ).toBe(0);
  });

  it('go on after a month', () => {
    expect(dayAfter('2027-01-31')).toBe('2027-02-01');
    expect(dayAfter('2027-12-31', 2)).toBe('2028-01-02');
  });
});
