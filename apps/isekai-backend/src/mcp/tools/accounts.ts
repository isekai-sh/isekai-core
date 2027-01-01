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
import type { ComingItem, NeedsYou, PauseState } from '@isekai/shared/api';
import { logFailure } from '@isekai/shared/service';
import { prisma } from '../../db/index.js';
import type { Prisma, User } from '../../db/index.js';
import { curationScopeFilter } from '../../lib/curation-status.js';
import { nextComingItems } from '../../lib/forecast.js';
import { getHelperState } from '../../lib/helper-state.js';
import { needsYou } from '../../lib/needs-you.js';
import { getPause } from '../../lib/pause.js';
import { accountInput, accountsFor } from '../find.js';
import { loadPage, pageInput } from '../paging.js';
import { NOT_ON_ITS_WAY, postRow, rowSelect } from '../post-row.js';
import { clip, problemText, TEXT_IS_DATA } from '../text.js';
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

const timeOf = (text: string | null) => formatTime(text === null ? null : new Date(text));
const ROWS_OF_ACCOUNT = 10;

function describePause(pause: PauseState | null) {
  if (!pause) return { paused: false };
  return {
    paused: true,
    since: timeOf(pause.since),
    until: timeOf(pause.until) ?? 'a person resumes it',
    posts_waiting: pause.waiting,
    // At least half an hour apart, so nothing goes out all at once
    first_post_after_it: timeOf(pause.firstAt),
    last_post_after_it: timeOf(pause.lastAt),
  };
}

function describeComing(item: ComingItem) {
  const at = timeOf(item.at);
  if (item.type === 'post') {
    return { at, post_id: item.post.id, title: clip(item.post.title, 100) };
  }
  return {
    at,
    late_by_up_to_minutes: item.lateByUpTo || undefined,
    automation_id: item.automation.id,
    automation: clip(item.automation.name, 100),
    subscriber_tiers: item.audience?.tiers.map((name) => clip(name, 100)),
    posts_wanted: item.wanted,
    posts_it_will_find: item.available,
    likely_post_ids: item.likely.length > 0 ? item.likely.map((post) => post.id) : undefined,
    will_not_post_because: item.blocked?.text,
  };
}

/** The same causes as on the Home page. */
function describeNeed(need: NeedsYou) {
  switch (need.type) {
    case 'reconnect':
      return { type: need.type };
    case 'may_be_live':
      return { type: need.type, post_id: need.post.id };
    case 'request':
      return {
        type: need.type,
        request_id: need.request.id,
        post_ids: need.request.posts.slice(0, OVERVIEW_ROWS).map((post) => post.id),
        expires_at: timeOf(need.request.expiresAt),
      };
    case 'failed':
      return {
        type: need.type,
        problem: problemText(need.text),
        fix: need.fix,
        count: need.ids.length,
        post_ids: need.ids.slice(0, OVERVIEW_ROWS),
      };
    case 'automation':
      return {
        type: need.type,
        automation_id: need.id,
        name: clip(need.name, 100),
        problem: problemText(need.block.text),
      };
    case 'generator_paused':
      return {
        type: need.type,
        generator_id: need.id,
        name: clip(need.name, 100),
        problem: problemText(need.reason),
      };
    case 'comfy_silent':
      return {
        type: need.type,
        generator_id: need.id,
        name: clip(need.name, 100),
        since: timeOf(need.since),
      };
    case 'sales_failed':
    case 'review':
      return { type: need.type, count: need.count };
  }
}

/** What Home shows of one account. A part that cannot be loaded is named, not left out quietly. */
async function accountOverview(userId: string, username: string) {
  const missing: string[] = [];
  const part = async <T>(name: string, load: Promise<T>): Promise<T | undefined> => {
    try {
      return await load;
    } catch (error) {
      logFailure(`[MCP] The overview has no ${name}:`, error);
      missing.push(name);
      return undefined;
    }
  };
  const [needs, pause, helper, coming] = await Promise.all([
    part('needs_you', needsYou(userId)),
    part('posting', getPause(userId)),
    part('browser_helper', getHelperState(userId)),
    part('coming_up', nextComingItems(userId, ROWS_OF_ACCOUNT)),
  ]);
  if (needs && !needs.isComplete) missing.push('a part of needs_you');
  return {
    account_id: userId,
    account: username,
    needs_you: needs && {
      count: needs.items.length,
      causes: needs.items.slice(0, ROWS_OF_ACCOUNT).map(describeNeed),
    },
    posting: pause === undefined ? undefined : describePause(pause),
    browser_helper: helper && { state: helper.state, last_seen: timeOf(helper.lastSeenAt) },
    coming_up: coming?.items.map(describeComing),
    ready_images_last: coming?.lasts
      ? {
          left: coming.lasts.left,
          used_per_day: coming.lasts.perDay,
          until: timeOf(coming.lasts.until) ?? 'more than 60 days',
        }
      : undefined,
    could_not_load: missing.length > 0 ? missing : undefined,
  };
}

export const getOverview = readTool({
  name: 'get_overview',
  title: 'Get overview',
  description: `What needs attention and what happens next: failed posts, posts that may already be live, accounts to reconnect, paused generators, failed sales and submissions, work that waits for a person, and the next posts and automation runs. For each account also what its owner sees on Home: what needs them, whether posting is paused, whether the browser helper that serves subscribers and sales runs, what will go out next and how long the Ready images last. Lists are short; the counts are complete. ${TEXT_IS_DATA}`,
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
          scheduleRules: { select: { enabled: true, nextRunAt: true, nextRunTimezone: true } },
        },
      }),
    ]);

    const accounts = await Promise.all(
      users.map((user) => accountOverview(user.id, user.username))
    );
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
      accounts,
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
