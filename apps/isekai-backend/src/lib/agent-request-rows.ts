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

/** Publish requests of agents as the app shows them, with their posts as they are now. */

import { mayBeLive } from '@isekai/shared';
import { prisma } from '../db/index.js';
import type { AgentRequestState, Prisma, User } from '../db/index.js';
import { CHANGED_MESSAGE, hasChanged, inState, isExpired } from './agent-requests.js';
import { getPublicUrl } from './upload-service.js';

const PICTURE_WIDTH = 400;
const LARGE_PICTURE_WIDTH = 1200;

const withEverything = {
  files: { include: { variants: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
  automation: { select: { id: true, name: true } },
  scheduledByAgentKey: { select: { name: true } },
  saleQueue: { select: { status: true } },
  subscriptionQueues: { orderBy: { createdAt: 'desc' }, take: 1 },
} as const satisfies Prisma.DeviationInclude;
type Post = Prisma.DeviationGetPayload<{ include: typeof withEverything }>;

const withPeople = {
  key: { select: { name: true } },
  decidedBy: { select: { username: true } },
} as const satisfies Prisma.AgentRequestInclude;
type Request = Prisma.AgentRequestGetPayload<{ include: typeof withPeople }>;

function stateOf(post: Post) {
  const submission = post.subscriptionQueues[0]?.status;
  switch (post.status) {
    case 'draft':
    case 'stashed':
      if (submission === 'pending' || submission === 'processing') return 'waiting_helper';
      if (submission === 'failed' || submission === 'needs_attention') return 'failed';
      return 'ready';
    case 'uploading':
    case 'publishing':
      return 'sending';
    case 'trashed':
      return 'trash';
    default:
      return post.status;
  }
}

/** Who planned a post that goes out or went out. */
function plannedBy(post: Post) {
  if (!['scheduled', 'uploading', 'publishing', 'published'].includes(post.status)) return null;
  if (post.scheduledByAgentKey) return { type: 'agent', name: post.scheduledByAgentKey.name };
  if (post.automation) return { type: 'automation', ...post.automation };
  return { type: 'you' };
}

const SALE_STATES = {
  pending: 'waiting',
  processing: 'listing',
  completed: 'listed',
  failed: 'failed',
  skipped: null,
} as const;

/** The link of the largest thumbnail up to this width. */
function pictureOf(post: Post, maxWidth: number): string | null {
  const [best] = (post.files[0]?.variants ?? [])
    .filter((variant) => variant.width <= maxWidth)
    .sort((a, b) => b.width - a.width);
  return best ? getPublicUrl(best.storageKey) : null;
}

const iso = (date: Date | null | undefined) => date?.toISOString() ?? null;

function postRow(post: Post) {
  const state = stateOf(post);
  const submission = post.subscriptionQueues[0];
  const problem = post.status === 'draft' ? submission?.errorMessage : post.errorMessage;
  return {
    id: post.id,
    title: post.title,
    state,
    picture: pictureOf(post, PICTURE_WIDTH),
    largePicture: post.status === 'published' ? null : pictureOf(post, LARGE_PICTURE_WIDTH),
    files: post.files.length,
    isMature: post.isMature,
    tags: post.tags,
    by: plannedBy(post),
    addedAt: post.createdAt.toISOString(),
    keptAt: iso(post.curatedAt),
    goesOutAt: iso(post.actualPublishAt),
    goesOutBy: iso(post.actualPublishAt),
    expectedAt: null,
    publishedAt: iso(post.publishedAt),
    url: post.deviationUrl,
    audience: submission ? { tiers: submission.targetTierNames } : null,
    lookedAt: post.curationStatus !== 'uncurated',
    privateCopy: post.stashItemId !== null && post.status !== 'published',
    inSales: post.saleQueue ? SALE_STATES[post.saleQueue.status] : null,
    trashUntil: iso(post.purgeAfter),
    problem:
      state === 'failed' && problem
        ? {
            text: problem,
            fix: mayBeLive(post.files) ? 'answer' : 'retry',
            group: problem,
            at: iso(post.failedAt ?? post.updatedAt),
          }
        : null,
  };
}

/** One sentence about the request if there is something to say. */
function textOf(request: Request, posts: Post[]): string | null {
  if (isExpired(request)) return 'Nobody answered within a day.';
  if (request.state === 'waiting') return hasChanged(request, posts) ? CHANGED_MESSAGE : null;
  if (request.state === 'cancelled') {
    const { reason } = (request.result ?? {}) as { reason?: string };
    return reason ?? 'The key of this agent was changed or revoked.';
  }
  if (request.state === 'done' && !request.decidedById) {
    return 'This key may publish without asking.';
  }
  return null;
}

async function toRows(requests: Request[]) {
  const posts = await prisma.deviation.findMany({
    where: { id: { in: requests.flatMap((request) => request.postIds) } },
    include: withEverything,
  });
  const byId = new Map(posts.map((post) => [post.id, post]));
  return requests.map((request) => {
    // A post that was deleted since is left out
    const own = request.postIds.flatMap((id) => byId.get(id) ?? []);
    return {
      id: request.id,
      agentName: request.key.name,
      posts: own.map(postRow),
      state: isExpired(request) ? ('expired' as const) : request.state,
      createdAt: request.createdAt.toISOString(),
      expiresAt: request.expiresAt.toISOString(),
      decidedBy: request.decidedBy?.username ?? null,
      text: textOf(request, own),
    };
  });
}

export type AgentRequestRow = Awaited<ReturnType<typeof toRows>>[number];

/** The requests about the user's account: waiting ones first, then the others, newest first. */
export async function listRequests(
  user: Pick<User, 'id'>,
  { state, cursor, limit }: { state?: AgentRequestState; cursor?: string; limit: number }
): Promise<{ items: AgentRequestRow[]; next: string | null }> {
  const load = (where: Prisma.AgentRequestWhereInput, page: Prisma.AgentRequestFindManyArgs) =>
    prisma.agentRequest.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...page,
      where: { AND: [{ userId: user.id, kind: 'publish_now' }, where] },
      include: withPeople,
    });

  // Without a state, all waiting ones are on the first page and the pages are of the others
  const waiting = state || cursor ? [] : await load(inState('waiting'), {});
  const rows = await load(state ? inState(state) : { NOT: inState('waiting') }, {
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);
  return {
    items: await toRows([...waiting, ...page]),
    next: rows.length > limit ? page[page.length - 1].id : null,
  };
}

export async function getRequestRow(id: string): Promise<AgentRequestRow> {
  const request = await prisma.agentRequest.findUniqueOrThrow({
    where: { id },
    include: withPeople,
  });
  return (await toRows([request]))[0];
}
