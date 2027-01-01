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

/** Actions on several posts, with a result for each. One that is refused does not stop the others. */

import { mayBeLive } from '@isekai/shared';
import { z } from 'zod4';
import { prisma } from '../db/index.js';
import type { Deviation } from '../db/index.js';
import { POST_NOT_FOUND, type AgentCall } from '../lib/agent-access.js';
import { withFiles, type DeviationWithFiles } from '../lib/deviation-actions.js';
import { AppError } from '../middleware/error.js';
import { idInput } from './text.js';
import { messageFor } from './tool.js';

export const MAX_POSTS = 50;

export const postIdsInput = z
  .array(idInput)
  .min(1)
  .max(MAX_POSTS)
  .describe(`Up to ${MAX_POSTS} ids from search_posts`);

/**
 * Run `work` on each post, one after the other. Posts outside the key's accounts are not found.
 *
 * @param work does it and returns what to tell about the post. Throw an `AppError` to refuse.
 */
export async function forEachPost(
  call: AgentCall,
  tool: string,
  postIds: string[],
  work: (post: DeviationWithFiles) => Promise<Record<string, unknown>>
) {
  const ids = [...new Set(postIds)];
  const posts = await prisma.deviation.findMany({
    where: { id: { in: ids }, userId: { in: call.agent.accountIds } },
    include: withFiles,
  });
  const byId = new Map(posts.map((post) => [post.id, post]));

  const results: Record<string, unknown>[] = [];
  let refused = 0;
  for (const id of ids) {
    const post = byId.get(id);
    try {
      if (!post) throw new AppError(404, POST_NOT_FOUND);
      const result = await work(post);
      call.done(post.userId, [id]);
      results.push({ post_id: id, ...result });
    } catch (error) {
      const reason = messageFor(tool, error);
      call.refused(reason, post?.userId, id);
      results.push({ post_id: id, refused: reason });
      refused++;
    }
  }
  return { done: results.length - refused, refused, results };
}

/** Agents leave posts alone that may be live already. Only a person can look and answer. */
export function refuseMayBeLive({ files }: Pick<DeviationWithFiles, 'files'>): void {
  if (mayBeLive(files)) {
    throw new AppError(
      409,
      'This post may already be live on DeviantArt. A person has to check that and answer in Isekai first.'
    );
  }
}

/** For a post that is not in the state the action needs. */
export const wrongStatus = (post: Pick<Deviation, 'status'>, needed: string) =>
  new AppError(409, `This needs ${needed}, and the post is "${post.status}".`);

/** Another change came first. */
export const justChanged = () =>
  new AppError(409, 'This post changed just now. Look at it with get_post before you try again.');
