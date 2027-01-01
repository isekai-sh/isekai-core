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
 * Requests of agents to publish posts now. A request keeps a fingerprint of each post, and
 * approving it publishes exactly those posts as they were, all of them or none.
 */

import { createHash } from 'crypto';
import { filesInOrder } from '@isekai/shared';
import { logFailure } from '@isekai/shared/service';
import { lockPosts } from '@isekai/shared/storage';
import { Prisma, prisma } from '../db/index.js';
import type { AgentRequest, AgentRequestState, User } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { publishDeviationNow } from '../queues/deviation-publisher.js';
import {
  AgentRefusal,
  assertStillAllowed,
  POST_NOT_FOUND,
  withDailyPosts,
  type Agent,
} from './agent-access.js';
import {
  assertPublishable,
  claimForPublishing,
  withFiles,
  type DeviationWithFiles,
} from './deviation-actions.js';

type Tx = Prisma.TransactionClient;

const REQUEST_LIFE_MS = 24 * 60 * 60 * 1000;
/** Prisma ends a transaction after 5 seconds otherwise. */
const MANY_POSTS = { timeout: 60_000 };

export const CHANGED_MESSAGE =
  'A post changed after the agent asked, so nothing is published. The agent has to ask again.';
const KEY_ENDED_MESSAGE =
  'The key of this agent no longer allows this, so its request was cancelled.';

export interface RefusedPost {
  postId: string;
  reason: string;
}

interface PublishDetails {
  /** Every post the agent named, also the refused ones */
  asked: string[];
  fingerprints: Record<string, string>;
  refused: RefusedPost[];
}
export const detailsOf = (request: AgentRequest) => request.details as unknown as PublishDetails;

/** Changes with everything that goes to DeviantArt, and with where the post stands. */
function fingerprint(post: DeviationWithFiles): string {
  const content = [
    post.status,
    post.scheduledAt,
    post.title,
    post.description,
    post.tags,
    post.categoryPath,
    post.galleryIds,
    post.isMature,
    post.matureLevel,
    post.allowComments,
    post.allowFreeDownload,
    post.isAiGenerated,
    post.noAi,
    post.addWatermark,
    post.displayResolution,
    post.stashOnly,
    post.uploadMode,
    filesInOrder(post.files).map((file) => [
      file.id,
      file.storageKey,
      file.originalFilename,
      file.mimeType,
      file.fileSize,
      file.publishState,
    ]),
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('base64url');
}

/** True if a post of the request is gone or not as it was. */
export function hasChanged(request: AgentRequest, posts: DeviationWithFiles[]): boolean {
  const { fingerprints } = detailsOf(request);
  const byId = new Map(posts.map((post) => [post.id, post]));
  return request.postIds.some((id) => {
    const post = byId.get(id);
    return !post || fingerprint(post) !== fingerprints[id];
  });
}

const stillWaiting = () =>
  ({ state: 'waiting', expiresAt: { gt: new Date() } }) satisfies Prisma.AgentRequestWhereInput;

export const isExpired = (request: AgentRequest) =>
  request.state === 'expired' || (request.state === 'waiting' && request.expiresAt <= new Date());

export function findAgentRequest(
  keyId: string,
  requestId: string,
  db: Tx = prisma
): Promise<AgentRequest | null> {
  return db.agentRequest.findUnique({ where: { keyId_requestId: { keyId, requestId } } });
}

/** True if the error means that the key has used this request id already. */
export function isRepeatedRequest(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------

/** Split the posts into those that can be published now and those that cannot, with the reason. */
async function sortOut(db: Tx, agent: Agent, ids: string[]) {
  const posts = await db.deviation.findMany({
    where: { id: { in: ids }, userId: { in: agent.accountIds } },
    include: withFiles,
  });
  if (new Set(posts.map((post) => post.userId)).size > 1) {
    throw new AppError(
      400,
      'These posts belong to different accounts. Make one request for each account.'
    );
  }

  const others = await db.agentRequest.findMany({
    where: { kind: 'publish_now', postIds: { hasSome: ids }, ...stillWaiting() },
  });
  const theirPosts = await db.deviation.findMany({
    where: { id: { in: others.flatMap((request) => request.postIds) } },
    include: withFiles,
  });
  // One that changed since can no longer be approved, so it does not stand in the way
  const asked = new Set(
    others
      .filter((request) => !hasChanged(request, theirPosts))
      .flatMap((request) => request.postIds)
  );

  const byId = new Map(posts.map((post) => [post.id, post]));
  const accepted: DeviationWithFiles[] = [];
  const refused: RefusedPost[] = [];
  for (const id of ids) {
    const post = byId.get(id);
    try {
      if (!post) throw new AppError(404, POST_NOT_FOUND);
      assertPublishable(post);
      if (asked.has(id)) {
        throw new AppError(409, 'This post already waits for the approval of a person.');
      }
      accepted.push(post);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      refused.push({ postId: id, reason: error.message });
    }
  }
  return { accepted, refused };
}

/** The id was used before: fine for the same posts, as the agent may have missed the answer. */
function repeated(request: AgentRequest, ids: string[]): AgentRequest {
  const isSame =
    request.kind === 'publish_now' &&
    JSON.stringify([...detailsOf(request).asked].sort()) === JSON.stringify([...ids].sort());
  if (!isSame) {
    throw new AppError(409, 'This request_id was used for something else. Use a new one.');
  }
  return request;
}

/** Ends work whose result exists already, so that what it has taken is given back. */
class AlreadyAsked extends Error {}

/**
 * Ask to publish posts now. Without approval on the key they are published at once.
 *
 * @returns no request if every post was refused
 */
export async function requestPublish(
  agent: Agent,
  requestId: string,
  postIds: string[]
): Promise<{ request: AgentRequest | null; refused: RefusedPost[] }> {
  const ids = [...new Set(postIds)];
  const answer = (request: AgentRequest) => ({ request, refused: detailsOf(request).refused });
  const earlier = await findAgentRequest(agent.keyId, requestId);
  if (earlier) return answer(repeated(earlier, ids));

  const first = await sortOut(prisma, agent, ids);
  if (first.accepted.length === 0) return { request: null, refused: first.refused };
  const [{ userId }] = first.accepted;
  const isDirect = !agent.publishNeedsApproval;

  const ask = () =>
    prisma.$transaction(async (tx) => {
      const key = await assertStillAllowed(tx, agent.keyId, {
        permission: 'publish',
        accountId: userId,
      });
      await lockPosts(tx, ids);
      if (await findAgentRequest(agent.keyId, requestId, tx)) throw new AlreadyAsked();

      const { accepted, refused } = await sortOut(tx, key, ids);
      if (
        accepted.length !== first.accepted.length ||
        key.publishNeedsApproval !== agent.publishNeedsApproval
      ) {
        throw new AppError(409, 'A post or this key changed just now. Make the same call again.');
      }

      const now = new Date();
      const details: PublishDetails = {
        asked: ids,
        fingerprints: Object.fromEntries(accepted.map((post) => [post.id, fingerprint(post)])),
        refused,
      };
      const request = await tx.agentRequest.create({
        data: {
          keyId: agent.keyId,
          userId,
          requestId,
          kind: 'publish_now',
          postIds: accepted.map((post) => post.id),
          details: details as unknown as Prisma.InputJsonObject,
          expiresAt: new Date(now.getTime() + REQUEST_LIFE_MS),
          ...(isDirect ? { state: 'done', decidedAt: now } : {}),
        },
      });
      if (isDirect) {
        for (const post of accepted) {
          await claimForPublishing(tx, post, { agentKeyId: agent.keyId });
        }
      }
      return { request, accepted };
    }, MANY_POSTS);

  try {
    const { request, accepted } = await withDailyPosts(
      agent.keyId,
      isDirect ? first.accepted.length : 0,
      ask
    );
    if (isDirect) await queueAll(accepted);
    return answer(request);
  } catch (error) {
    if (!(error instanceof AlreadyAsked) && !isRepeatedRequest(error)) throw error;
    return answer(repeated((await findAgentRequest(agent.keyId, requestId))!, ids));
  }
}

/** The posts are saved as publishing, so past-due recovery queues any that fails here. */
async function queueAll(posts: DeviationWithFiles[]): Promise<void> {
  for (const post of posts) {
    try {
      await publishDeviationNow(post.id, post.userId, post.uploadMode);
    } catch (error) {
      logFailure(`[Agent Request] Could not queue post ${post.id}:`, error);
    }
  }
}

// ---------------------------------------------------------------------------
// Answering. Only the account the request is about can see and answer it.
// ---------------------------------------------------------------------------

function assertWaiting(request: AgentRequest): void {
  if (isExpired(request)) {
    throw new AppError(409, 'This request has expired. The agent has to ask again.');
  }
  if (request.state !== 'waiting') {
    throw new AppError(409, 'This request was already answered or cancelled.');
  }
}

async function findOwn(user: Pick<User, 'id'>, id: string): Promise<AgentRequest> {
  const request = await prisma.agentRequest.findFirst({
    where: { id, userId: user.id, kind: 'publish_now' },
  });
  if (!request) throw new AppError(404, 'Request not found');
  return request;
}

async function cancelRequest(id: string, reason: string): Promise<void> {
  await prisma.agentRequest.updateMany({
    where: { id, state: 'waiting' },
    data: { state: 'cancelled', decidedAt: new Date(), result: { reason } },
  });
}

class PostChanged extends Error {}

/** Publish what the agent asked for. Of two clicks, the second is refused. */
export async function approveRequest(user: Pick<User, 'id'>, id: string): Promise<void> {
  const request = await findOwn(user, id);
  assertWaiting(request);
  const { keyId, userId, postIds } = request;

  const approve = () =>
    prisma.$transaction(async (tx) => {
      // The key first, as everything that ends requests does
      await assertStillAllowed(tx, keyId, { permission: 'publish', accountId: userId });
      await tx.$queryRaw`SELECT "id" FROM "agent_requests" WHERE "id" = ${id} FOR UPDATE`;
      assertWaiting(await tx.agentRequest.findUniqueOrThrow({ where: { id } }));

      await lockPosts(tx, postIds);
      const posts = await tx.deviation.findMany({
        where: { id: { in: postIds }, userId },
        include: withFiles,
      });
      if (hasChanged(request, posts)) throw new PostChanged();
      for (const post of posts) await claimForPublishing(tx, post, { agentKeyId: keyId });
      await tx.agentRequest.update({
        where: { id },
        data: { state: 'done', decidedById: user.id, decidedAt: new Date() },
      });
      return posts;
    }, MANY_POSTS);

  let posts: DeviationWithFiles[];
  try {
    posts = await withDailyPosts(keyId, postIds.length, approve);
  } catch (error) {
    if (error instanceof PostChanged) {
      await cancelRequest(id, CHANGED_MESSAGE);
      throw new AppError(409, CHANGED_MESSAGE);
    }
    if (error instanceof AgentRefusal && error.reason !== 'daily_limit') {
      await cancelRequest(id, KEY_ENDED_MESSAGE);
      throw new AppError(409, KEY_ENDED_MESSAGE);
    }
    throw error;
  }
  await queueAll(posts);
}

export async function refuseRequest(user: Pick<User, 'id'>, id: string): Promise<void> {
  assertWaiting(await findOwn(user, id));
  const refused = await prisma.agentRequest.updateMany({
    where: { id, userId: user.id, ...stillWaiting() },
    data: { state: 'refused', decidedById: user.id, decidedAt: new Date() },
  });
  if (refused.count === 0) assertWaiting(await findOwn(user, id));
}

export function countWaitingRequests(user: Pick<User, 'id'>): Promise<number> {
  return prisma.agentRequest.count({
    where: { userId: user.id, kind: 'publish_now', ...stillWaiting() },
  });
}

/** The filter for requests in a state, with those that nobody has marked as expired yet. */
export function inState(state: AgentRequestState): Prisma.AgentRequestWhereInput {
  if (state === 'waiting') return stillWaiting();
  if (state !== 'expired') return { state };
  return { OR: [{ state }, { state: 'waiting', expiresAt: { lte: new Date() } }] };
}
