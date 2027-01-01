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

/**
 * The way for tools to reach accounts and posts. Everything here stays within the accounts of the
 * key and notes them in the activity log.
 */

import type { Prisma } from '../db/index.js';
import { prisma } from '../db/index.js';
import type { AgentCall } from '../lib/agent-access.js';
import { AppError } from '../middleware/error.js';
import { idInput } from './text.js';

/** The argument for tools that can look at one account or at all of them. */
export const accountInput = idInput
  .optional()
  .describe('Only this account (id from list_accounts). Without it: every account of the key');

/** The account the agent named, or all accounts of the key. Use it in every `where`. */
export function accountsFor(call: AgentCall, accountId: string | undefined): string[] {
  const ids = accountId === undefined ? call.agent.accountIds : [accountId];
  if (ids.length === 0) {
    throw new AppError(
      403,
      'This key covers no account at the moment. Ask the person who created it to add one in Isekai.'
    );
  }
  for (const id of ids) call.requireAccount(id);
  return ids;
}

/**
 * A post of one of the key's accounts. Any other post is not found, so that an agent cannot learn
 * which ones exist.
 */
export async function findPost<Include extends Prisma.DeviationInclude>(
  call: AgentCall,
  postId: string,
  include: Include
): Promise<Prisma.DeviationGetPayload<{ include: Include }>> {
  const post = await prisma.deviation.findFirst({
    where: { id: postId, userId: { in: call.agent.accountIds } },
    include,
  });
  if (!post) {
    throw new AppError(
      404,
      'Post not found in the accounts of this key. Use search_posts to find it.'
    );
  }
  call.done(post.userId, [post.id]);
  return post as Prisma.DeviationGetPayload<{ include: Include }>;
}
