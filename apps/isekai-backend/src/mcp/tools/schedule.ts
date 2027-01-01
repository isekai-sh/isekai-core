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

import { z } from 'zod4';
import { withDailyPost } from '../../lib/agent-access.js';
import {
  cancelPost,
  parseScheduleDate,
  reschedulePost,
  schedulePost,
} from '../../lib/deviation-actions.js';
import { AppError } from '../../middleware/error.js';
import { forEachPost, MAX_POSTS, postIdsInput, refuseMayBeLive } from '../batch.js';
import { idInput } from '../text.js';
import { agentEarliest, formatTime, timeInput } from '../time.js';
import { writeTool } from '../tool.js';

const MINUTE_MS = 60_000;

/** Times from `from` to `to` with the same space between them, on whole minutes. */
export function spreadTimes(count: number, from: Date, to: Date): Date[] {
  const step = count > 1 ? (to.getTime() - from.getTime()) / (count - 1) : 0;
  return Array.from({ length: count }, (_, index) => {
    if (index === 0) return from;
    return new Date(Math.floor((from.getTime() + index * step) / MINUTE_MS) * MINUTE_MS);
  });
}

function checkTime(time: Date): void {
  if (time < agentEarliest()) {
    throw new AppError(
      400,
      'Agents can only schedule posts at least 1 hour ahead. Use a later time, or request_publish_now.'
    );
  }
  parseScheduleDate(time.toISOString());
}

export const schedulePosts = writeTool({
  name: 'schedule_posts',
  title: 'Schedule posts',
  description:
    'Schedule drafts and failed posts, or move scheduled ones, at least 1 hour and at most 365 days ahead. Give "posts" with a time for each, or "spread" to divide them evenly over a range in the order of the ids. Each post goes out up to 5 minutes after its time. Scheduling and moving count towards the posts per day of the key.',
  permission: 'schedule',
  destructive: true,
  idempotent: true,
  input: {
    posts: z
      .array(z.strictObject({ post_id: idInput, at: timeInput }))
      .min(1)
      .max(MAX_POSTS)
      .optional()
      .describe('Posts with a time for each'),
    spread: z
      .strictObject({
        post_ids: postIdsInput,
        from: timeInput.describe('Time of the first post'),
        to: timeInput.describe('Time of the last post'),
      })
      .optional()
      .describe('Posts to divide evenly over a range'),
  },
  async run({ posts, spread }, call) {
    if (!posts === !spread) throw new AppError(400, 'Give either "posts" or "spread".');
    if (spread && spread.to < spread.from) {
      throw new AppError(400, 'The range ends before it starts.');
    }
    const ids = posts ? posts.map((post) => post.post_id) : spread!.post_ids;
    if (new Set(ids).size < ids.length) throw new AppError(400, 'Name each post only once.');
    const times = posts
      ? posts.map((post) => post.at)
      : spreadTimes(ids.length, spread!.from, spread!.to);
    const timeOf = new Map(ids.map((id, index) => [id, times[index]]));

    return forEachPost(call, 'schedule_posts', ids, async (post) => {
      const time = timeOf.get(post.id)!;
      const isScheduled = post.status === 'scheduled';
      // A repeated call
      if (isScheduled && post.scheduledAt?.getTime() === time.getTime()) {
        return { status: 'scheduled', publishes_at: formatTime(post.actualPublishAt) };
      }
      refuseMayBeLive(post);
      checkTime(time);

      const act = isScheduled ? reschedulePost : schedulePost;
      const { keyId } = call.agent;
      const saved = await withDailyPost(keyId, () => act(post, time, { agentKeyId: keyId }));
      return { status: 'scheduled', publishes_at: formatTime(new Date(saved.actualPublishAt!)) };
    });
  },
});

export const unschedulePosts = writeTool({
  name: 'unschedule_posts',
  title: 'Unschedule posts',
  description:
    'Take scheduled posts out of the schedule. They become drafts again, which automations may publish.',
  permission: 'schedule',
  destructive: true,
  idempotent: true,
  input: { post_ids: postIdsInput },
  run: ({ post_ids }, call) =>
    forEachPost(call, 'unschedule_posts', post_ids, async (post) => {
      refuseMayBeLive(post);
      const { status } = await cancelPost(post);
      return { status };
    }),
});
