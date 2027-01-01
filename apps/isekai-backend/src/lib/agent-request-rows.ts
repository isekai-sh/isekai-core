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

import type { AgentRequestRow } from '@isekai/shared/api';
import { prisma } from '../db/index.js';
import type { AgentRequestState, Prisma, User } from '../db/index.js';
import { CHANGED_MESSAGE, hasChanged, inState, isExpired } from './agent-requests.js';
import { withFiles, type DeviationWithFiles } from './deviation-actions.js';
import { postRowsByIds } from './post-row.js';

const withPeople = {
  key: { select: { name: true } },
  decidedBy: { select: { username: true } },
} as const satisfies Prisma.AgentRequestInclude;
type Request = Prisma.AgentRequestGetPayload<{ include: typeof withPeople }>;

/** One sentence about the request if there is something to say. */
function textOf(request: Request, posts: DeviationWithFiles[]): string | null {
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

function stateOf(request: Request): AgentRequestRow['state'] {
  if (isExpired(request)) return 'expired';
  return request.state === 'approved' ? 'done' : request.state;
}

/** @param requests all about the same account */
async function toRows(userId: string, requests: Request[]): Promise<AgentRequestRow[]> {
  const ids = requests.flatMap((request) => request.postIds);
  const [posts, rows] = await Promise.all([
    prisma.deviation.findMany({ where: { id: { in: ids }, userId }, include: withFiles }),
    postRowsByIds(userId, ids),
  ]);
  const byId = new Map(posts.map((post) => [post.id, post]));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  return requests.map((request) => ({
    id: request.id,
    agentName: request.key.name,
    // A post that was deleted since is left out
    posts: request.postIds.flatMap((id) => rowById.get(id) ?? []),
    state: stateOf(request),
    createdAt: request.createdAt.toISOString(),
    expiresAt: request.expiresAt.toISOString(),
    decidedBy: request.decidedBy?.username ?? null,
    text: textOf(
      request,
      request.postIds.flatMap((id) => byId.get(id) ?? [])
    ),
  }));
}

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
    items: await toRows(user.id, [...waiting, ...page]),
    next: rows.length > limit ? page[page.length - 1].id : null,
  };
}

export async function getRequestRow(id: string): Promise<AgentRequestRow> {
  const request = await prisma.agentRequest.findUniqueOrThrow({
    where: { id },
    include: withPeople,
  });
  return (await toRows(request.userId, [request]))[0];
}
