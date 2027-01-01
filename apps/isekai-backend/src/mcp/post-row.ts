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
import type { Prisma } from '../db/index.js';
import { clip, problemText } from './text.js';
import { formatTime } from './time.js';

/** What a row needs from the database. */
export const rowSelect = {
  id: true,
  userId: true,
  title: true,
  status: true,
  errorMessage: true,
  scheduledAt: true,
  actualPublishAt: true,
  publishedAt: true,
  createdAt: true,
  user: { select: { username: true } },
  files: { select: { publishState: true } },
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

export function postRow(post: RowPost) {
  return {
    id: post.id,
    account: post.user.username,
    title: clip(post.title, 100),
    status: post.status,
    created_at: formatTime(post.createdAt),
    publishes_at: publishTime(post),
    published_at: formatTime(post.publishedAt),
    files: post.files.length,
    may_already_be_live: needsLiveAnswer(post) || undefined,
    problem: post.status === 'published' ? undefined : problemText(post.errorMessage),
  };
}
