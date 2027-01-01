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

/** The settings that the form edits, without anything of React. */
import { hashKey } from '@tanstack/react-query';
import type { AutomationInput, AutomationRow, ScheduleLine } from '@isekai/shared/api';
import { intervalText, listText, WEEK } from '@isekai/shared/automation-text';
import { spreadDay } from '@isekai/shared/spread';

/** Everything but on and off, which has its own switch. */
export type Settings = Omit<AutomationInput, 'on'>;

/** What the form knows of a saved automation. */
export function settingsOf(row: AutomationRow): Settings {
  const { name, schedule, audience, takes, lateByUpTo, privateOnly, savedPriceId } = row;
  const { fillIn, always } = row;
  return {
    name,
    schedule,
    audience,
    takes,
    lateByUpTo,
    privateOnly,
    savedPriceId,
    fillIn,
    always,
  };
}

export const isSame = (a: unknown, b: unknown) => hashKey([a]) === hashKey([b]);

/** A daily number as lines: its times, and a second line if they take different numbers. */
export function spreadLines(perDay: number): ScheduleLine[] {
  const lines: ScheduleLine[] = [];
  for (const { time, posts } of spreadDay(perDay)) {
    const line = lines.find((other) => other.posts === posts);
    if (line) line.times!.push(time);
    else lines.push({ posts, times: [time], days: [] });
  }
  return lines;
}

/** How many posts a day, if every line is for every day at set times. */
export function perDayOf(schedule: ScheduleLine[]): number | null {
  if (schedule.length === 0) return null;
  let total = 0;
  for (const { posts, times, days } of schedule) {
    if (!times || days.length > 0) return null;
    total += posts * times.length;
  }
  return total;
}

export const WEEKLY: ScheduleLine[] = [{ posts: 1, times: ['18:00'], days: ['friday'] }];

/** Starts with "3 a day", oldest first, for everyone. */
export const newSettings = (): Settings => ({
  name: '',
  schedule: spreadLines(3),
  audience: { type: 'everyone' },
  takes: 'oldest',
  lateByUpTo: 0,
  privateOnly: false,
  savedPriceId: null,
  fillIn: {},
  always: {},
});

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

function whenText(schedule: ScheduleLine[]): string {
  const perDay = perDayOf(schedule);
  if (perDay) return `${perDay} a day`;
  const [first] = schedule;
  if (schedule.length !== 1) return 'Several times';
  if (first.everyMinutes) return `Every ${intervalText(first.everyMinutes)}`;
  const days = WEEK.filter((day) => first.days.includes(day));
  if (days.join() === WEEK.slice(0, 5).join()) return 'Weekdays';
  return days.length > 0 ? listText(days.map((day) => `${capital(day)}s`)) : 'Every day';
}

/** A name for those who do not want to think of one: "3 a day", "Fridays for Tall" */
export function suggestName({ schedule, audience, savedPriceId, privateOnly }: Settings): string {
  const ending =
    audience.type === 'subscribers'
      ? audience.tiers.length > 0
        ? ` for ${listText(audience.tiers)}`
        : ' for subscribers'
      : savedPriceId !== null
        ? ', then for sale'
        : privateOnly
          ? ', private'
          : '';
  return (whenText(schedule) + ending).slice(0, 100);
}

/**
 * "1930", "19.30" and "19" as "19:30" and "19:00". What is no time stays as it was typed, so that
 * it can be corrected.
 */
export function readTime(text: string): string {
  const typed = text.trim();
  const match = /^(\d{1,2})(?:[:.h ]?([0-5]\d))?$/.exec(typed);
  if (!match || Number(match[1]) > 23) return typed;
  return `${match[1].padStart(2, '0')}:${match[2] ?? '00'}`;
}
