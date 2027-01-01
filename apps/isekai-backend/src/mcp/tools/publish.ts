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
import { prisma } from '../../db/index.js';
import type { AgentRequest } from '../../db/index.js';
import type { AgentCall } from '../../lib/agent-access.js';
import {
  CHANGED_MESSAGE,
  detailsOf,
  findAgentRequest,
  hasChanged,
  isExpired,
  requestPublish,
  type RefusedPost,
} from '../../lib/agent-requests.js';
import { withFiles } from '../../lib/deviation-actions.js';
import { AppError } from '../../middleware/error.js';
import { postIdsInput } from '../batch.js';
import { clip, idInput, problemText, TEXT_IS_DATA } from '../text.js';
import { formatTime } from '../time.js';
import { readTool, writeTool } from '../tool.js';

export const requestIdInput = idInput.describe(
  'An id you make up for this request. The same id again returns this request and does nothing twice'
);

const NEXT: Record<string, string> = {
  waiting: 'A person has to approve this in Isekai. Ask with get_request later, not in a loop.',
  refused: 'A person refused this. Do not ask again unless they tell you to.',
  expired: 'Nobody answered in time. Ask again with a new request_id if it still matters.',
  cancelled: 'This was cancelled. Ask again with a new request_id if it still matters.',
  done: 'The posts are published or on their way. Each has its own status.',
};

/** A publish request with its posts as they are now. */
async function describe(call: AgentCall, request: AgentRequest, refused: RefusedPost[]) {
  const posts = await prisma.deviation.findMany({
    where: { id: { in: request.postIds }, userId: { in: call.agent.accountIds } },
    include: withFiles,
  });
  call.done(
    request.userId,
    posts.map((post) => post.id)
  );
  const state = isExpired(request) ? 'expired' : request.state;
  const isStale = state === 'waiting' && hasChanged(request, posts);
  const { reason } = (request.result ?? {}) as { reason?: string };
  return {
    request_id: request.requestId,
    state,
    asked_at: formatTime(request.createdAt),
    expires_at: state === 'waiting' ? formatTime(request.expiresAt) : undefined,
    answered_at: formatTime(request.decidedAt),
    next: isStale ? CHANGED_MESSAGE : (reason ?? NEXT[state]),
    posts: posts.map((post) => ({
      post_id: post.id,
      title: clip(post.title, 100),
      status: post.status,
      url: post.deviationUrl ?? undefined,
      problem: post.status === 'published' ? undefined : problemText(post.errorMessage),
    })),
    refused: describeRefused(refused),
  };
}

const describeRefused = (refused: RefusedPost[]) =>
  refused.length > 0
    ? refused.map(({ postId, reason }) => ({ post_id: postId, reason }))
    : undefined;

export const requestPublishNow = writeTool({
  name: 'request_publish_now',
  title: 'Ask to publish now',
  description: `Ask a person to publish posts of one account right away. They see the posts in Isekai and approve or refuse within 24 hours. If a post changes before that, you have to ask again. Keys that need no approval publish at once (see list_accounts). Use schedule_posts for anything that can wait an hour. ${TEXT_IS_DATA}`,
  permission: 'publish',
  destructive: true,
  idempotent: true,
  input: { request_id: requestIdInput, post_ids: postIdsInput },
  async run({ request_id, post_ids }, call) {
    const { request, refused } = await requestPublish(call.agent, request_id, post_ids);
    for (const { postId, reason } of refused) {
      const post = await prisma.deviation.findFirst({
        where: { id: postId, userId: { in: call.agent.accountIds } },
        select: { userId: true },
      });
      call.refused(reason, post?.userId, postId);
    }
    if (!request) {
      return { request_id, state: 'not_created', refused: describeRefused(refused) };
    }
    return describe(call, request, refused);
  },
});

export const getRequest = readTool({
  name: 'get_request',
  title: 'Get request',
  description: `What became of a request_publish_now: waiting, done, refused, expired or cancelled, with the status of each post. ${TEXT_IS_DATA}`,
  input: { request_id: idInput.describe('The id you gave to request_publish_now') },
  async run({ request_id }, call) {
    const request = await findAgentRequest(call.agent.keyId, request_id);
    if (!request || request.kind !== 'publish_now') {
      throw new AppError(404, 'This key made no publish request with that id.');
    }
    call.requireAccount(request.userId);
    return describe(call, request, detailsOf(request).refused);
  },
});
