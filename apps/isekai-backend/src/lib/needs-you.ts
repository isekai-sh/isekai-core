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

/** What waits for a person, for Home and for agents. */
import { logFailure } from '@isekai/shared/service';
import type { NeedsYou, PostRow } from '@isekai/shared/api';
import { prisma } from '../db/index.js';
import { listRequests } from './agent-request-rows.js';
import { automationStatuses } from './forecast.js';
import { findPostRows, postRowsByIds, tabWhere } from './post-row.js';

/** A restart of ComfyUI is nothing to tell anybody. */
const COMFY_SILENT_MS = 10 * 60_000;
/** Retry of a group sends its ids back, so there is a limit. The next ones follow after it. */
const MAX_FAILED = 1000;
const MAX_REQUESTS = 50;
const SAMPLE = 4;

async function reconnect(userId: string): Promise<NeedsYou[]> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { deviantArtAuthState: true, refreshTokenExpiresAt: true },
  });
  const isConnected =
    user.deviantArtAuthState === 'active' && user.refreshTokenExpiresAt > new Date();
  return isConnected ? [] : [{ type: 'reconnect' }];
}

/** Agents that ask to publish, the one that expires first on top. */
async function requests(userId: string): Promise<NeedsYou[]> {
  const { items } = await listRequests({ id: userId }, { state: 'waiting', limit: MAX_REQUESTS });
  const rows = await postRowsByIds(userId, [
    ...new Set(items.flatMap(({ posts }) => posts.map(({ id }) => id))),
  ]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return items
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
    .map((request) => ({
      type: 'request',
      request: {
        ...request,
        state: 'waiting',
        posts: request.posts.flatMap(({ id }) => byId.get(id) ?? []),
      },
    }));
}

/** Failed posts: one by one if they may be live, the others by cause. */
async function failures(userId: string): Promise<{ mayBeLive: NeedsYou[]; failed: NeedsYou[] }> {
  const rows = await findPostRows(userId, {
    where: tabWhere(userId, 'failed'),
    orderBy: [{ failedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    take: MAX_FAILED,
  });
  const mayBeLive: NeedsYou[] = [];
  const groups = new Map<string, PostRow[]>();
  for (const post of rows) {
    if (post.problem?.fix === 'answer') mayBeLive.push({ type: 'may_be_live', post });
    else {
      const group = post.problem?.group ?? '';
      groups.set(group, [...(groups.get(group) ?? []), post]);
    }
  }
  const failed = [...groups].map(([group, posts]): NeedsYou => {
    const problem = posts[0].problem;
    return {
      type: 'failed',
      group,
      text: problem?.text ?? 'The cause is not known',
      fix: problem?.fix ?? 'retry',
      ...(problem?.field && { field: problem.field }),
      ids: posts.map(({ id }) => id),
      sample: posts.slice(0, SAMPLE),
    };
  });
  return { mayBeLive, failed };
}

async function automations(userId: string): Promise<NeedsYou[]> {
  const on = await prisma.automation.findMany({
    where: { userId, enabled: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  });
  if (on.length === 0) return [];
  const statuses = await automationStatuses(userId);
  return on.flatMap(({ id, name }): NeedsYou[] => {
    const block = statuses.get(id)?.block;
    // These two stop the whole account, which is said once
    if (!block || block.reason === 'paused' || block.reason === 'reconnect') return [];
    return [{ type: 'automation', id, name, block }];
  });
}

async function failedSales(userId: string): Promise<NeedsYou[]> {
  const count = await prisma.saleQueue.count({ where: { userId, status: 'failed' } });
  return count > 0 ? [{ type: 'sales_failed', count }] : [];
}

async function pausedGenerators(userId: string): Promise<NeedsYou[]> {
  const recipes = await prisma.generationRecipe.findMany({
    where: { userId, enabled: true, pausedAt: { not: null } },
    orderBy: [{ pausedAt: 'desc' }, { id: 'asc' }],
    select: { id: true, name: true, pauseReason: true },
  });
  return recipes.map(({ id, name, pauseReason }) => ({
    type: 'generator_paused',
    id,
    name,
    reason: pauseReason ?? 'It failed several times.',
  }));
}

/** ComfyUI servers that do not answer and that a generator needs. */
async function silentServers(userId: string): Promise<NeedsYou[]> {
  const servers = await prisma.comfyConnection.findMany({
    where: {
      userId,
      enabled: true,
      unreachableSince: { lte: new Date(Date.now() - COMFY_SILENT_MS) },
      recipes: { some: { enabled: true } },
    },
    orderBy: [{ unreachableSince: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, unreachableSince: true },
  });
  return servers.map(({ id, name, unreachableSince }) => ({
    type: 'comfy_silent',
    id,
    name,
    since: unreachableSince!.toISOString(),
  }));
}

async function toReview(userId: string): Promise<NeedsYou[]> {
  const count = await prisma.deviation.count({ where: tabWhere(userId, 'review') });
  return count > 0 ? [{ type: 'review', count }] : [];
}

/**
 * All of it, in the order of Home.
 *
 * @returns `isComplete` false if a part could not be loaded; the rest is still there
 */
export async function needsYou(
  userId: string
): Promise<{ items: NeedsYou[]; isComplete: boolean }> {
  let isComplete = true;
  const load = async <T>(name: string, part: (userId: string) => Promise<T>, none: T) => {
    try {
      return await part(userId);
    } catch (error) {
      isComplete = false;
      logFailure(`[Home] Could not load ${name}:`, error);
      return none;
    }
  };
  const nothing: NeedsYou[] = [];
  const [connection, asked, { mayBeLive, failed }, ...rest] = await Promise.all([
    load('the connection', reconnect, nothing),
    load('requests of agents', requests, nothing),
    load('failed posts', failures, { mayBeLive: nothing, failed: nothing }),
    load('blocked automations', automations, nothing),
    load('failed sales', failedSales, nothing),
    load('paused generators', pausedGenerators, nothing),
    load('ComfyUI servers', silentServers, nothing),
    load('images to review', toReview, nothing),
  ]);
  return {
    items: [...connection, ...mayBeLive, ...asked, ...failed, ...rest.flat()],
    isComplete,
  };
}
