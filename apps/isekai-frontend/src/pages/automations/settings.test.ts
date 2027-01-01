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
import type { ScheduleLine } from '@isekai/shared/api';
import { aRun, aPublishedPost, aScheduledPost } from '@/fixtures/rows';
import { runReason, runText } from './run-text';
import { newSettings, perDayOf, readTime, spreadLines, suggestName } from './settings';

describe('readTime', () => {
  it.each([
    ['1930', '19:30'],
    ['19.30', '19:30'],
    [' 9:05 ', '09:05'],
    ['905', '09:05'],
    ['19', '19:00'],
    ['0', '00:00'],
  ])('reads %s as %s', (typed, time) => expect(readTime(typed)).toBe(time));

  it.each(['24:00', '1975', '7pm', ''])('leaves %j as it is', (typed) =>
    expect(readTime(typed)).toBe(typed)
  );
});

describe('a daily number', () => {
  it('always shows its times', () => {
    expect(spreadLines(3)).toEqual([{ posts: 1, times: ['10:30', '15:30', '20:30'], days: [] }]);
  });
  it.each([1, 5, 24, 25, 50, 100])('of %i stays that number', (perDay) => {
    expect(perDayOf(spreadLines(perDay))).toBe(perDay);
  });
  it('is not claimed for other days or intervals', () => {
    expect(perDayOf([{ posts: 1, times: ['10:00'], days: ['friday'] }])).toBeNull();
    expect(perDayOf([{ posts: 1, everyMinutes: 60, days: [] }])).toBeNull();
    expect(perDayOf([])).toBeNull();
  });
});

describe('suggestName', () => {
  const named = (schedule: ScheduleLine[], changes = {}) =>
    suggestName({ ...newSettings(), schedule, ...changes });
  it('says when and for whom', () => {
    expect(suggestName(newSettings())).toBe('3 a day');
    const friday: ScheduleLine[] = [{ posts: 1, times: ['11:00'], days: ['friday'] }];
    expect(named(friday, { audience: { type: 'subscribers', tiers: ['Tall'] } })).toBe(
      'Fridays for Tall'
    );
    expect(named([{ posts: 1, everyMinutes: 120, days: [] }])).toBe('Every 2 hours');
    expect(named(friday, { savedPriceId: 'p1' })).toBe('Fridays, then for sale');
  });
});

describe('the result of a run', () => {
  it('counts what went out, failed and is still to come', () => {
    const waiting = aScheduledPost();
    expect(runText(aRun())).toBe('1 of 1 went out');
    expect(runText(aRun({ wanted: 5, taken: 5, wentOut: 2, failed: 1, onTheWay: 2 }))).toBe(
      '2 of 5 went out, 1 failed, 2 still to come'
    );
    expect(runText(aRun({ wanted: 1, wentOut: 0, onTheWay: 1, sample: [waiting] }))).toBe(
      '1 of 1 on the way'
    );
    expect(
      runText(aRun({ wentOut: 1, sample: [{ ...aPublishedPost(), privateCopy: true }] }))
    ).toBe('1 of 1 uploaded as private');
    const forTall = { ...aPublishedPost(), privateCopy: true, audience: { tiers: ['Tall'] } };
    expect(
      runText(aRun({ wanted: 2, taken: 2, wentOut: 0, failed: 1, onTheWay: 1, sample: [forTall] }))
    ).toBe('0 of 2 went out, 1 failed, 1 still to come');
  });

  it('does not wait for posts that were deleted', () => {
    // A large run, of which the sample shows only a part
    const run = aRun({ wanted: 15, taken: 15, wentOut: 12, onTheWay: 0 });
    expect(runText(run)).toBe('12 of 15 went out, 3 changed by you since');
  });

  it('gives the reason, also for runs of older versions', () => {
    const nothing = aRun({
      wanted: 5,
      taken: 0,
      wentOut: 0,
      outcome: 'nothing',
      reason: { code: 'no_images', text: 'No Ready images were left.' },
      sample: [],
    });
    expect(runText(nothing)).toBe('0 of 5 went out');
    expect(runReason(nothing)).toBe('No Ready images were left.');
    const old = aRun({ detailed: false, sample: [] });
    expect(runText(old)).toBe('1 image taken');
    expect(runReason(old)).toBe('No details were kept before this version.');
    expect(runText(aRun({ outcome: 'missed', missed: 4 }))).toBe('4 runs missed');
  });
});
