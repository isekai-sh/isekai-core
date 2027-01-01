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
import type { PostRow } from './api/index.js';
import { dayAndTime, postSentence } from './post-text.js';

const timeZone = 'Asia/Jakarta';
// Fri 1 Jan 2027, 18:00 in Jakarta
const now = new Date('2027-01-01T11:00:00Z');
const post = (changes: Partial<PostRow>): PostRow => ({
  id: '1',
  title: 'Moonlit Lantern',
  state: 'ready',
  picture: null,
  largePicture: null,
  files: 1,
  isMature: false,
  tags: [],
  by: null,
  addedAt: '2026-12-29T05:00:00Z',
  keptAt: null,
  goesOutAt: null,
  goesOutBy: null,
  expectedAt: null,
  publishedAt: null,
  url: null,
  audience: null,
  lookedAt: true,
  privateCopy: false,
  inSales: null,
  trashUntil: null,
  check: null,
  problem: null,
  ...changes,
});
const scheduled = (changes: Partial<PostRow>) =>
  post({
    state: 'scheduled',
    by: { type: 'you' },
    goesOutAt: '2027-01-05T12:30:00Z',
    goesOutBy: '2027-01-05T12:30:00Z',
    ...changes,
  });
const problem = { text: 'DeviantArt wants fewer tags', fix: 'edit', group: 'tags' } as const;

describe('postSentence', () => {
  it.each<[string, PostRow]>([
    ['In Review since Tue 29 Dec 2026', post({ state: 'review' })],
    // Not known is not the same as none
    ['Ready', post({})],
    [
      'Ready. Already private on DeviantArt; only you or a subscriber automation can publish it.',
      post({ privateCopy: true }),
    ],
    ['Goes out Tue 5 Jan 19:30', scheduled({})],
    [
      'Goes out Tue 5 Jan between 19:30 and 19:35, planned by Daily gallery',
      scheduled({
        goesOutBy: '2027-01-05T12:35:00Z',
        by: { type: 'automation', id: 'a', name: 'Daily gallery' },
      }),
    ],
    [
      'Goes out Tue 5 Jan 19:30, planned by agent Claude',
      scheduled({ by: { type: 'agent', name: 'Claude' } }),
    ],
    [
      'Waits until posting resumes, then about Sat 9 Jan 09:05',
      scheduled({ expectedAt: '2027-01-09T02:05:00Z' }),
    ],
    [
      'Going out now',
      scheduled({ goesOutAt: '2027-01-01T11:00:00Z', goesOutBy: '2027-01-01T11:00:00Z' }),
    ],
    [
      'Late since today 17:30, trying again',
      scheduled({ goesOutAt: '2027-01-01T10:30:00Z', goesOutBy: '2027-01-01T10:30:00Z' }),
    ],
    ['Going out now', post({ state: 'sending' })],
    [
      'For subscribers of Tall. Waiting for your browser helper',
      post({ state: 'waiting_helper', audience: { tiers: ['Tall'] } }),
    ],
    ['Went out yesterday 21:36', post({ state: 'published', publishedAt: '2026-12-31T14:36:00Z' })],
    [
      'Sent to subscribers of Tall today 17:36',
      post({
        state: 'published',
        publishedAt: '2027-01-01T10:36:00Z',
        audience: { tiers: ['Tall'] },
      }),
    ],
    [
      'Failed today 13:09: DeviantArt wants fewer tags',
      post({ state: 'failed', problem: { ...problem, at: '2027-01-01T06:09:00Z' } }),
    ],
    [
      'In Trash, deleted for good on Fri 8 Jan',
      post({ state: 'trash', trashUntil: '2027-01-08T03:00:00Z' }),
    ],
  ])('%s', (sentence, row) => {
    expect(postSentence(row, { timeZone, now })).toBe(sentence);
  });

  it('names the automations that can take a Ready post', () => {
    expect(
      postSentence(post({}), { timeZone, now, takenBy: ['Daily gallery', 'Evening set'] })
    ).toBe('Ready. Daily gallery or Evening set can take it at any time.');
  });

  it('says that no automation takes it only if that is known', () => {
    expect(postSentence(post({}), { timeZone, now, takenBy: [] })).toBe(
      'Ready. It goes out only when you schedule it.'
    );
  });

  it('keeps the sentence short with many automations', () => {
    const takenBy = ['Daily gallery', 'Evening set', 'Night', 'Weekend'];
    expect(postSentence(post({}), { timeZone, now, takenBy })).toBe(
      'Ready. Daily gallery, Evening set or 2 others can take it at any time.'
    );
  });

  it('counts days on the server, not in UTC', () => {
    // 00:30 in Jakarta is still the day before in UTC
    expect(dayAndTime(new Date('2027-01-01T17:30:00Z'), timeZone, now)).toBe('Tomorrow 00:30');
  });
});
