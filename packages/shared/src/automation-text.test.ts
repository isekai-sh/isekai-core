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
import type { AutomationInput, ScheduleLine } from './api/index.js';
import { automationProblems, automationSentence, postsPerDay } from './automation-text.js';
import { spreadDay } from './spread.js';

const line = (changes: Partial<ScheduleLine> = {}): ScheduleLine => ({
  posts: 1,
  times: ['10:30', '15:30', '20:30'],
  days: [],
  ...changes,
});
const every = (everyMinutes: number, changes: Partial<ScheduleLine> = {}): ScheduleLine => ({
  posts: 1,
  everyMinutes,
  days: [],
  ...changes,
});
const subscribers = (...tiers: string[]): Partial<AutomationInput> => ({
  audience: { type: 'subscribers', tiers },
});
const input = (changes: Partial<AutomationInput> = {}): AutomationInput => ({
  name: 'Daily gallery',
  on: true,
  schedule: [line()],
  audience: { type: 'everyone' },
  takes: 'oldest',
  lateByUpTo: 0,
  privateOnly: false,
  savedPriceId: null,
  fillIn: {},
  always: {},
  ...changes,
});
const tagsOf = (count: number) => Array.from({ length: count }, (_, index) => `tag${index}`);

describe('automationSentence', () => {
  it.each<[string, Partial<AutomationInput>]>([
    ['3 posts a day, at 10:30, 15:30 and 20:30. Oldest first.', {}],
    [
      '1 post a day, at 15:30. In random order.',
      { schedule: [line({ times: ['15:30'] })], takes: 'random' },
    ],
    [
      '6 posts a day, 2 each at 10:30, 15:30 and 20:30. Oldest first.',
      { schedule: [line({ posts: 2 })] },
    ],
    [
      '5 posts for subscribers of Tall every Friday at 11:00. Newest first.',
      {
        ...subscribers('Tall'),
        schedule: [line({ posts: 5, times: ['11:00'], days: ['friday'] })],
        takes: 'newest',
      },
    ],
    [
      '2 posts every Monday and Friday at 09:00 and 18:00. Oldest first.',
      { schedule: [line({ times: ['18:00', '09:00'], days: ['friday', 'monday'] })] },
    ],
    [
      '4 posts every weekday, 2 each at 09:00 and 18:00. Oldest first.',
      {
        schedule: [
          line({
            posts: 2,
            times: ['09:00', '18:00'],
            days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
          }),
        ],
      },
    ],
    ['2 posts every hour. Oldest first.', { schedule: [every(60, { posts: 2 })] }],
    [
      '1 post every 90 minutes, only every Sunday. Oldest first.',
      { schedule: [every(90, { days: ['sunday'] })] },
    ],
    [
      '3 posts a day, 1 at 10:30 and 2 at 18:00. Oldest first.',
      { schedule: [line({ posts: 2, times: ['18:00'] }), line({ times: ['10:30'] })] },
    ],
    [
      '1 post a day, at 10:30; 5 posts every Friday at 11:00. All for subscribers of Grande and Tall. Oldest first.',
      {
        ...subscribers('Grande', 'Tall'),
        schedule: [
          line({ times: ['10:30'] }),
          line({ posts: 5, times: ['11:00'], days: ['friday'] }),
        ],
      },
    ],
    [
      '3 posts a day, at 10:30, 15:30 and 20:30, up to 5 minutes later. Oldest first. Then put up for sale.',
      { lateByUpTo: 5, savedPriceId: 'price' },
    ],
    ['3 private uploads a day, at 10:30, 15:30 and 20:30. Oldest first.', { privateOnly: true }],
    ['No times yet.', { schedule: [] }],
  ])('%s', (sentence, changes) => {
    expect(automationSentence(input(changes))).toBe(sentence);
  });

  it('counts the times of a large daily number instead of listing them', () => {
    const times = spreadDay(50);
    const schedule = [2, 3].map((posts) =>
      line({ posts, times: times.filter((each) => each.posts === posts).map(({ time }) => time) })
    );
    expect(automationSentence(input({ schedule }))).toBe(
      '50 posts a day, at 24 times from 00:30 to 23:30. Oldest first.'
    );
  });
});

describe('automationProblems', () => {
  it('finds nothing wrong with good settings', () => {
    expect(automationProblems(input())).toEqual({});
    const fillIn = {
      tags: { value: ['a'], replace: true },
      displaySize: { value: 8, replace: false },
    };
    const schedule = [every(15), every(10_080)];
    expect(automationProblems(input({ ...subscribers('Tall'), schedule, fillIn }))).toEqual({});
  });

  it.each<[string, string, Partial<AutomationInput>]>([
    ['name', 'Enter a name', { name: '  ' }],
    ['name', 'at most 100', { name: 'x'.repeat(101) }],
    ['schedule', 'Add a time', { schedule: [] }],
    ['schedule', 'at most 10', { schedule: Array.from({ length: 11 }, () => line()) }],
    ['schedule.0.posts', '1 to 100', { schedule: [line({ posts: 0 })] }],
    ['schedule.0.posts', '1 to 100', { schedule: [line({ posts: 1.5 })] }],
    ['schedule.1.times.0', 'such as 19:30', { schedule: [line(), line({ times: ['25:00'] })] }],
    ['schedule.0.times.1', 'twice', { schedule: [line({ times: ['09:00', '09:00'] })] }],
    ['schedule.0.times', 'Add a time', { schedule: [line({ times: [] })] }],
    ['schedule.0', 'either', { schedule: [line({ everyMinutes: 60 })] }],
    ['schedule.0.everyMinutes', '15 minutes', { schedule: [every(14)] }],
    ['audience.tiers', 'Name a tier', subscribers()],
    ['audience.tiers', 'twice', subscribers('Tall', 'tall ')],
    ['savedPriceId', 'for everyone', { ...subscribers('Tall'), savedPriceId: 'p' }],
    ['savedPriceId', 'Choose a saved', { savedPriceId: '' }],
    ['privateOnly', 'private', { privateOnly: true, savedPriceId: 'p' }],
    ['fillIn.description', 'Write a', { fillIn: { description: { value: ' ', replace: false } } }],
    ['fillIn.tags', 'Add a tag', { fillIn: { tags: { value: [], replace: false } } }],
    ['fillIn.tags', 'at most 30', { fillIn: { tags: { value: tagsOf(31), replace: false } } }],
    ['fillIn.folderIds', 'Choose', { fillIn: { folderIds: { value: [], replace: false } } }],
    ['fillIn.displaySize', 'size', { fillIn: { displaySize: { value: 9, replace: false } } }],
  ])('%s: %s', (field, text, changes) => {
    const problems = automationProblems(input(changes));
    expect(Object.keys(problems)).toEqual([field]);
    expect(problems[field]).toContain(text);
  });

  it('lets what older versions allowed stay, until it is changed', () => {
    const old = input({
      schedule: [every(5), ...Array.from({ length: 11 }, () => line())],
      fillIn: { tags: { value: tagsOf(40), replace: false } },
      privateOnly: true,
      savedPriceId: 'p',
    });
    expect(automationProblems({ ...old, name: 'New' }, old)).toEqual({});
    const changed = { ...old, schedule: [every(6), ...old.schedule.slice(1)] };
    expect(Object.keys(automationProblems(changed, old))).toEqual(['schedule.0.everyMinutes']);

    const empty = input({ on: false, schedule: [] });
    expect(automationProblems(empty, empty)).toEqual({});
    expect(automationProblems({ ...empty, on: true }, empty)).toEqual({ schedule: 'Add a time' });
  });
});

describe('postsPerDay', () => {
  it('is the average over a week, for all lines together', () => {
    expect(postsPerDay([])).toBe(0);
    expect(postsPerDay([every(60)])).toBe(24);
    expect(postsPerDay([line({ posts: 5 }), line({ posts: 20, times: ['20:00'] })])).toBe(35);
    expect(postsPerDay([line({ posts: 7, times: ['18:00'], days: ['friday'] })])).toBe(1);
  });
});
