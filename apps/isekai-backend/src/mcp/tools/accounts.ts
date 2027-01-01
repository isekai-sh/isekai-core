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

import { FILE_MAY_BE_LIVE } from '@isekai/shared';
import { prisma } from '../../db/index.js';
import type { Prisma, User } from '../../db/index.js';
import { curationScopeFilter } from '../../lib/curation-status.js';
import { accountInput, accountsFor } from '../find.js';
import { loadPage, pageInput } from '../paging.js';
import { NOT_ON_ITS_WAY, postRow, rowSelect } from '../post-row.js';
import { clip, TEXT_IS_DATA } from '../text.js';
import { formatTime, nextRunOf } from '../time.js';
import { readTool } from '../tool.js';

/** How many of each kind the overview names. The counts are always complete. */
const OVERVIEW_ROWS = 5;

function isConnected(user: Pick<User, 'deviantArtAuthState' | 'refreshTokenExpiresAt'>) {
  return user.deviantArtAuthState === 'active' && user.refreshTokenExpiresAt > new Date();
}

export const listAccounts = readTool({
  name: 'list_accounts',
  title: 'List accounts',
  description:
    'The DeviantArt accounts this key covers, with their ids, whether they are connected and how many posts they have in each status. Also says what this key may do. Start here.',
  input: pageInput,
  async run(args, call) {
    const { agent } = call;
    const key = {
      name: agent.name,
      permissions: ['read', ...agent.permissions],
      calls_per_minute: agent.callsPerMinute,
      posts_per_day: agent.postsPerDay,
      publish_now_needs_approval: agent.publishNeedsApproval,
    };
    if (agent.accountIds.length === 0) return { key, accounts: [], total: 0 };

    const { rows, next_cursor } = await loadPage(
      args,
      { field: 'username', kind: 'text', direction: 'asc' },
      ({ where, ...page }) =>
        prisma.user.findMany({
          where: { AND: [{ id: { in: agent.accountIds } }, where] },
          select: {
            id: true,
            username: true,
            deviantArtAuthState: true,
            refreshTokenExpiresAt: true,
          },
          ...page,
        })
    );
    const counts = await prisma.deviation.groupBy({
      by: ['userId', 'status'],
      where: { userId: { in: rows.map((user) => user.id) } },
      _count: { _all: true },
    });

    return {
      key,
      accounts: rows.map((user) => {
        call.requireAccount(user.id);
        return {
          id: user.id,
          username: user.username,
          connected: isConnected(user),
          posts: Object.fromEntries(
            counts
              .filter((count) => count.userId === user.id)
              .map((count) => [count.status, count._count._all])
          ),
        };
      }),
      total: agent.accountIds.length,
      next_cursor,
    };
  },
});

async function countAndLatest(
  where: Prisma.DeviationWhereInput,
  orderBy: Prisma.DeviationOrderByWithRelationInput
) {
  const [count, posts] = await Promise.all([
    prisma.deviation.count({ where }),
    prisma.deviation.findMany({
      where,
      orderBy: [orderBy, { id: 'asc' }],
      take: OVERVIEW_ROWS,
      select: rowSelect,
    }),
  ]);
  return { count, posts: posts.map(postRow) };
}

export const getOverview = readTool({
  name: 'get_overview',
  title: 'Get overview',
  description: `What needs attention and what happens next: failed posts, posts that may already be live, accounts to reconnect, paused generators, failed sales and submissions, work that waits for a person, and the next posts and automation runs. Names up to ${OVERVIEW_ROWS} of each; the counts are complete. ${TEXT_IS_DATA}`,
  input: { account_id: accountInput },
  async run({ account_id }, call) {
    const userId = { in: accountsFor(call, account_id) };
    const mayBeLive = { ...NOT_ON_ITS_WAY, files: { some: FILE_MAY_BE_LIVE } };

    const [
      failed,
      uncertain,
      next,
      users,
      paused,
      sales,
      submissions,
      review,
      uncurated,
      curated,
      automations,
    ] = await Promise.all([
      countAndLatest(
        { userId, status: 'failed', files: { none: FILE_MAY_BE_LIVE } },
        { failedAt: { sort: 'desc', nulls: 'last' } }
      ),
      countAndLatest({ userId, ...mayBeLive }, { updatedAt: 'desc' }),
      countAndLatest(
        { userId, status: { in: ['scheduled', 'uploading', 'publishing'] } },
        { actualPublishAt: 'asc' }
      ),
      prisma.user.findMany({
        where: { id: userId },
        orderBy: { username: 'asc' },
        select: {
          id: true,
          username: true,
          deviantArtAuthState: true,
          refreshTokenExpiresAt: true,
        },
      }),
      prisma.generationRecipe.findMany({
        where: { userId, pausedAt: { not: null } },
        orderBy: { pausedAt: 'desc' },
        select: { name: true, pausedAt: true, user: { select: { username: true } } },
      }),
      prisma.saleQueue.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
      prisma.subscriptionQueue.groupBy({
        by: ['status'],
        where: { userId },
        _count: { _all: true },
      }),
      prisma.deviation.count({ where: { userId, status: 'review' } }),
      prisma.deviation.count({
        where: { userId, status: 'draft', ...curationScopeFilter('uncurated') },
      }),
      prisma.deviation.count({
        where: { userId, status: 'draft', ...curationScopeFilter('curated') },
      }),
      prisma.automation.findMany({
        where: { userId, enabled: true },
        select: {
          id: true,
          name: true,
          enabled: true,
          user: { select: { username: true } },
          scheduleRules: { select: { enabled: true, nextRunAt: true } },
        },
      }),
    ]);

    const disconnected = users.filter((user) => !isConnected(user));
    const runs = automations
      .map((automation) => ({ ...automation, nextRun: nextRunOf(automation) }))
      .filter((automation) => automation.nextRun)
      .sort((a, b) => Number(a.nextRun) - Number(b.nextRun));
    const countOf = (rows: { status: string; _count: { _all: number } }[], ...names: string[]) =>
      rows
        .filter((row) => names.includes(row.status))
        .reduce((total, row) => total + row._count._all, 0);

    return {
      needs_attention: {
        failed_posts: failed,
        // Only a person can say what happened to these, in Isekai
        posts_that_may_already_be_live: uncertain,
        accounts_to_reconnect: {
          count: disconnected.length,
          accounts: disconnected.slice(0, OVERVIEW_ROWS).map((user) => user.username),
        },
        paused_generators: {
          count: paused.length,
          generators: paused.slice(0, OVERVIEW_ROWS).map((recipe) => ({
            account: recipe.user.username,
            name: clip(recipe.name, 100),
            paused_at: formatTime(recipe.pausedAt),
          })),
        },
        failed_sales: countOf(sales, 'failed'),
        failed_subscription_submissions: countOf(submissions, 'failed', 'needs_attention'),
      },
      waiting_for_a_person: { in_review: review, drafts_to_curate: uncurated },
      ready_drafts: curated,
      queues: {
        sales_waiting: countOf(sales, 'pending', 'processing'),
        subscription_submissions_waiting: countOf(submissions, 'pending', 'processing'),
      },
      next_posts: next,
      next_automation_runs: {
        count: runs.length,
        runs: runs.slice(0, OVERVIEW_ROWS).map((automation) => ({
          automation_id: automation.id,
          account: automation.user.username,
          name: clip(automation.name, 100),
          at: formatTime(automation.nextRun),
        })),
      },
    };
  },
});
