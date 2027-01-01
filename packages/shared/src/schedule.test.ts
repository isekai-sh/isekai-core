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
import {
  describePosts,
  describeRule,
  describeSchedule,
  firstRun,
  formatDateTime,
  fromZoned,
  planRun,
  runAfter,
  toZoned,
  zoneName,
  type ScheduleRule,
} from './schedule.js';

const WIB = 'Asia/Jakarta';
const NEW_YORK = 'America/New_York';
const at = (day: string, time: string, zone = WIB) => {
  const [year, month, date] = day.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return fromZoned({ year, month, day: date, hour, minute }, zone);
};
const daily = (timeOfDay: string, daysOfWeek?: string[]): ScheduleRule => ({
  type: 'fixed_time',
  timeOfDay,
  daysOfWeek,
});
const every = (intervalMinutes: number, daysOfWeek?: string[]): ScheduleRule => ({
  type: 'fixed_interval',
  intervalMinutes,
  daysOfWeek,
});
const quota = (dailyQuota: number, daysOfWeek?: string[]): ScheduleRule => ({
  type: 'daily_quota',
  dailyQuota,
  daysOfWeek,
});

describe('times in a zone', () => {
  it('converts both ways', () => {
    expect(at('2027-01-01', '18:00').toISOString()).toBe('2027-01-01T11:00:00.000Z');
    expect(toZoned(new Date('2027-01-01T17:30:00Z'), WIB)).toEqual({
      year: 2027,
      month: 1,
      day: 2,
      hour: 0,
      minute: 30,
    });
  });

  it('moves a time skipped by a clock change to after it, and takes the first of two', () => {
    expect(at('2027-03-14', '02:30', NEW_YORK).toISOString()).toBe('2027-03-14T07:30:00.000Z');
    expect(at('2027-11-07', '01:30', NEW_YORK).toISOString()).toBe('2027-11-07T05:30:00.000Z');
  });
});

describe('runAfter', () => {
  it('runs a fixed time on the next allowed day', () => {
    // 1 January 2027 is a Friday
    const rule = daily('11:00', ['friday']);
    expect(runAfter(rule, at('2027-01-01', '10:59'), WIB)).toEqual(at('2027-01-01', '11:00'));
    expect(runAfter(rule, at('2027-01-01', '11:00'), WIB)).toEqual(at('2027-01-08', '11:00'));
  });

  it('treats an empty list of weekdays as every day', () => {
    expect(runAfter(daily('11:00', []), at('2027-01-01', '12:00'), WIB)).toEqual(
      at('2027-01-02', '11:00')
    );
  });

  it('keeps the clock time and runs once a day across both clock changes', () => {
    const rule = daily('01:30');
    let run = at('2027-11-06', '00:00', NEW_YORK);
    const runs = Array.from({ length: 3 }, () => (run = runAfter(rule, run, NEW_YORK)!));
    expect(runs.map((date) => formatDateTime(date, NEW_YORK, run))).toEqual([
      'Sat 6 Nov, 01:30 EDT',
      'Sun 7 Nov, 01:30 EDT',
      'Mon 8 Nov, 01:30 EST',
    ]);

    run = at('2027-03-13', '12:00', NEW_YORK);
    const spring = Array.from(
      { length: 2 },
      () => (run = runAfter(daily('09:00'), run, NEW_YORK)!)
    );
    expect(spring.map((date) => date.toISOString())).toEqual([
      '2027-03-14T13:00:00.000Z',
      '2027-03-15T13:00:00.000Z',
    ]);
  });

  it('continues an interval at the start of the next allowed day', () => {
    const rule = every(360, ['friday']);
    expect(runAfter(rule, at('2027-01-01', '20:00'), WIB)).toEqual(at('2027-01-08', '00:00'));
  });

  it('has no run for a rule without a valid time or interval', () => {
    expect(runAfter({ type: 'fixed_time' }, new Date(), WIB)).toBeNull();
    expect(runAfter({ type: 'fixed_interval' }, new Date(), WIB)).toBeNull();
  });
});

describe('planRun', () => {
  it('runs 23:58 after midnight, and not again for the day before', () => {
    const planned = at('2027-01-01', '23:58');
    const plan = planRun(daily('23:58'), planned, at('2027-01-02', '00:01'), WIB);
    expect(plan).toEqual({ slot: planned, isDue: true, next: at('2027-01-02', '23:58') });
  });

  it('counts an interval from the planned time, not from when it ran', () => {
    const planned = at('2027-01-01', '10:00');
    expect(planRun(every(60), planned, at('2027-01-01', '10:04'), WIB).next).toEqual(
      at('2027-01-01', '11:00')
    );
  });

  it('runs once after 20 minutes of downtime', () => {
    const now = at('2027-01-01', '11:20');
    expect(planRun(daily('11:00'), at('2027-01-01', '11:00'), now, WIB)).toEqual({
      slot: at('2027-01-01', '11:00'),
      isDue: true,
      next: at('2027-01-02', '11:00'),
    });
    expect(planRun(every(5), at('2027-01-01', '11:00'), now, WIB)).toEqual({
      slot: now,
      isDue: true,
      next: at('2027-01-01', '11:25'),
    });
  });

  it('runs only the latest missed time after two days, and only if it was today', () => {
    const planned = at('2027-01-01', '11:00');
    expect(planRun(daily('11:00'), planned, at('2027-01-03', '12:00'), WIB)).toEqual({
      slot: at('2027-01-03', '11:00'),
      isDue: true,
      next: at('2027-01-04', '11:00'),
    });
    expect(planRun(daily('11:00'), planned, at('2027-01-03', '10:00'), WIB)).toEqual({
      slot: at('2027-01-02', '11:00'),
      isDue: false,
      next: at('2027-01-03', '11:00'),
    });
    expect(planRun(every(1440), planned, at('2027-01-03', '10:00'), WIB)).toEqual({
      slot: at('2027-01-02', '11:00'),
      isDue: false,
      next: at('2027-01-03', '11:00'),
    });
  });
});

describe('firstRun', () => {
  it('is always in the future', () => {
    const now = at('2027-01-01', '11:00');
    expect(firstRun(daily('11:00'), now, WIB)).toEqual(at('2027-01-02', '11:00'));
    expect(firstRun(every(60), now, WIB)).toEqual(at('2027-01-01', '12:00'));
    expect(firstRun(quota(3), now, WIB)).toEqual(at('2027-01-01', '11:05'));
  });

  it('continues an interval from its last run, unless that is overdue', () => {
    const last = { at: new Date(at('2027-01-01', '10:30').getTime() + 3_000), timeZone: 'UTC' };
    expect(firstRun(every(60), at('2027-01-01', '10:50'), WIB, last)).toEqual(
      at('2027-01-01', '11:30')
    );
    expect(firstRun(every(60), at('2027-01-01', '11:50'), WIB, last)).toEqual(
      at('2027-01-01', '12:50')
    );
  });

  it('keeps the hour of a rule when the server moves from UTC to another zone', () => {
    // It ran at 11:00 UTC, which is 18:00 in Jakarta
    const last = { at: new Date('2027-01-01T11:00:00Z'), timeZone: 'UTC' };
    expect(firstRun(daily('11:00'), at('2027-01-02', '08:00'), WIB, last)).toEqual(
      at('2027-01-02', '11:00')
    );
  });

  it('does not run 11:00 twice when a move west brings 11:00 round again', () => {
    const last = { at: new Date('2027-01-01T11:00:00Z'), timeZone: 'UTC' };
    const now = new Date('2027-01-01T12:00:00Z'); // 07:00 in New York
    expect(firstRun(daily('11:00'), now, NEW_YORK, last)).toEqual(
      at('2027-01-02', '11:00', NEW_YORK)
    );
  });

  it('starts a daily quota on the next day if it has run today in another zone', () => {
    const last = { at: new Date('2027-01-01T00:45:00Z'), timeZone: 'UTC' };
    expect(firstRun(quota(10), at('2027-01-01', '10:00'), WIB, last)).toEqual(
      at('2027-01-02', '00:00')
    );
  });
});

describe('text', () => {
  const now = at('2027-01-01', '08:00');

  it('names zones the way people do', () => {
    const winter = new Date('2027-01-01T00:00:00Z');
    const summer = new Date('2027-07-01T00:00:00Z');
    expect(zoneName(WIB)).toBe('WIB');
    expect(zoneName('UTC')).toBe('UTC');
    expect(zoneName('Europe/Berlin', winter)).toBe('CET');
    expect(zoneName('Europe/London', summer)).toBe('BST');
    expect(zoneName(NEW_YORK, summer)).toBe('EDT');
    expect(zoneName('Asia/Kathmandu')).toBe('Kathmandu time');
  });

  it('writes dates with the zone, and the year only if it is another one', () => {
    expect(formatDateTime(new Date('2027-01-01T11:00:00Z'), WIB, now)).toBe('Fri 1 Jan, 18:00 WIB');
    expect(formatDateTime(new Date('2026-12-31T10:05:00Z'), WIB, now)).toBe(
      'Thu 31 Dec 2026, 17:05 WIB'
    );
  });

  it.each([
    [
      { ...daily('11:00', ['friday']), deviationsPerInterval: 5 },
      'Every Friday at 11:00 WIB: 5 posts',
    ],
    [daily('9:05'), 'Every day at 09:05 WIB: 1 post'],
    [
      daily('11:00', ['friday', 'monday', 'sunday']),
      'Every Monday, Friday and Sunday at 11:00 WIB: 1 post',
    ],
    [
      daily('11:00', ['monday', 'tuesday', 'wednesday', 'thursday', 'friday']),
      'Every weekday at 11:00 WIB: 1 post',
    ],
    [{ ...every(60), deviationsPerInterval: 2 }, 'Every hour: 2 posts'],
    [
      every(360, ['saturday', 'sunday']),
      'Every 6 hours, only on Saturdays and Sundays (WIB): 1 post',
    ],
    [quota(3), 'Every day from 00:00 WIB, 5 minutes apart: 3 posts'],
  ])('describes a rule in one sentence', (rule, sentence) => {
    expect(describeRule(rule, {}, WIB, now)).toBe(sentence);
  });

  it('says where the posts of an automation go', () => {
    const subscription = { kind: 'subscription', subscriptionTierName: 'Gold' };
    expect(describePosts({ stashOnlyByDefault: true }, 1)).toBe('1 draft to Sta.sh');
    expect(describePosts({ ...subscription, subscriptionDryRun: false }, 2)).toBe(
      '2 posts for the Gold tier'
    );
    expect(describePosts(subscription, 2)).toBe('2 drafts checked for the Gold tier (dry run)');
    expect(describeSchedule(every(90), WIB)).toBe('Every 90 minutes');
  });
});
