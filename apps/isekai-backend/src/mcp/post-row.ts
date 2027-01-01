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

/** One post as a short row, for every list that has posts. */

import { mayBeLive } from '@isekai/shared';
import { postSentence } from '@isekai/shared/post-text';
import type { Prisma } from '../db/index.js';
import { postRowSelect, toPostRow } from '../lib/post-row.js';
import { clip, problemText } from './text.js';
import { formatTime, serverTimezone } from './time.js';

/** What a row needs from the database. */
export const rowSelect = {
  ...postRowSelect,
  user: {
    select: {
      username: true,
      postingPausedAt: true,
      // They can take any Ready post
      automations: {
        where: { enabled: true },
        select: { name: true },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      },
    },
  },
} as const satisfies Prisma.DeviationSelect;

type RowPost = Prisma.DeviationGetPayload<{ select: typeof rowSelect }>;

/** While a post is on its way out, Isekai still finds out by itself. */
export const NOT_ON_ITS_WAY: Prisma.DeviationWhereInput = {
  status: { in: ['review', 'draft', 'stashed', 'failed'] },
};

/** Nobody knows if the post is on DeviantArt already, and a person has to look. */
export function needsLiveAnswer(post: Pick<RowPost, 'status' | 'files'>): boolean {
  return ['review', 'draft', 'stashed', 'failed'].includes(post.status) && mayBeLive(post.files);
}

/** When it goes out, with the random delay that is added to the time people chose. */
export const publishTime = (post: Pick<RowPost, 'actualPublishAt' | 'scheduledAt'>) =>
  formatTime(post.actualPublishAt ?? post.scheduledAt);

/** The state of a post as the app shows it, in one sentence, and who chose its time. */
export function postStanding(post: RowPost) {
  const row = toPostRow(post);
  const isHeld = row.state === 'scheduled' && post.user.postingPausedAt;
  const sentence = isHeld
    ? 'Waits until a person resumes posting in Isekai'
    : postSentence(row, {
        timeZone: serverTimezone(),
        takenBy: post.user.automations.map((automation) => automation.name),
      });
  return {
    state: row.state,
    sentence: problemText(sentence),
    planned_by: row.by
      ? row.by.type === 'you'
        ? 'a person'
        : `${row.by.type} "${clip(row.by.name, 100)}"`
      : undefined,
  };
}

export function postRow(post: RowPost) {
  return {
    id: post.id,
    account: post.user.username,
    title: clip(post.title, 100),
    status: post.status,
    ...postStanding(post),
    created_at: formatTime(post.createdAt),
    publishes_at: publishTime(post),
    published_at: formatTime(post.publishedAt),
    files: post.files.length,
    may_already_be_live: needsLiveAnswer(post) || undefined,
    problem: post.status === 'published' ? undefined : problemText(post.errorMessage),
  };
}
