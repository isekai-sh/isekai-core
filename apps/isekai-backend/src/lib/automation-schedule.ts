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

import { isDeepStrictEqual } from 'node:util';
import {
  canonicalizeSubscriptionTierNames,
  freshDrafts,
  savedNextRun,
  stagedDrafts,
  uncheckedDrafts,
} from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import {
  firstRun,
  nextDayOf,
  postsPerRun,
  runAfter,
  startOfDay,
  type ScheduleRule,
} from '@isekai/shared/schedule';
import { prisma } from '../db/index.js';
import type { Automation, AutomationScheduleRule, Prisma, User } from '../db/index.js';

/** What the app shows about the next runs of automations. The publisher does the running. */

type Account = Pick<User, 'id' | 'deviantArtAuthState'>;

/** Nothing of an account runs while DeviantArt has to be reconnected. */
export function isActive(automation: Pick<Automation, 'enabled'>, user: Account): boolean {
  return automation.enabled && user.deviantArtAuthState === 'active';
}

/** When a rule runs next, or null if it does not run. */
export function nextRunOf(
  rule: AutomationScheduleRule,
  isAutomationActive: boolean,
  now = new Date()
): Date | null {
  if (!isAutomationActive || !rule.enabled) return null;
  const timeZone = serverTimeZone();
  // After an upgrade or a new timezone, the publisher needs up to a minute to save it
  return savedNextRun(rule, timeZone) ?? firstRun(rule, now, timeZone);
}

export function serializeRule(rule: AutomationScheduleRule, isAutomationActive: boolean) {
  const { nextRunTimezone: _zone, ...fields } = rule;
  return {
    ...fields,
    nextRunAt: nextRunOf(rule, isAutomationActive)?.toISOString() ?? null,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

/** The earliest next run among the rules, as an ISO string. */
export function earliestRun(rules: { nextRunAt: string | null }[]): string | null {
  const times = rules.flatMap((rule) => rule.nextRunAt ?? []);
  return times.sort()[0] ?? null;
}

/** True if both versions of a rule run at the same times. */
export function isSameSchedule(before: AutomationScheduleRule, after: AutomationScheduleRule) {
  const key = (rule: AutomationScheduleRule) => [
    rule.enabled,
    rule.timeOfDay,
    rule.intervalMinutes,
    rule.dailyQuota,
    Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.length > 0
      ? [...rule.daysOfWeek].map(String).sort()
      : null,
  ];
  return isDeepStrictEqual(key(before), key(after));
}

export interface UpcomingRun {
  automationId: string;
  ruleId: string;
  runAt: string;
  /** How many drafts the run takes */
  posts: number;
  /** How many of them exist now, after the runs before it have taken theirs */
  ready: number;
}

/** Drafts left for the runs to come. All automations of an account share the fresh ones. */
export interface DraftStock {
  /** Free for publishing automations */
  fresh: number;
  /** Of the fresh ones, free for subscription automations too */
  freshForSubscriptions: number;
  /** Already on Sta.sh, by subscription automation */
  staged: Map<string, number>;
}

interface PlannedRule {
  automation: Pick<Automation, 'id' | 'kind'>;
  rule: ScheduleRule & { id: string };
  nextRunAt: Date;
  /** Posts that a daily quota still has for the day of its next run */
  quotaLeft: number;
}

/** Play the coming runs forward, in order, each taking its drafts from what is left. */
export function simulateRuns(
  rules: PlannedRule[],
  stock: DraftStock,
  timeZone: string,
  limit: number
): UpcomingRun[] {
  const runs: UpcomingRun[] = [];
  const queue = rules.map((planned) => ({ ...planned }));
  while (runs.length < limit && queue.length > 0) {
    queue.sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime());
    const planned = queue[0];
    const { automation, rule, nextRunAt } = planned;
    const isQuota = rule.type === 'daily_quota';
    let next: Date | null;

    if (isQuota && planned.quotaLeft <= 0) {
      next = nextDayOf(rule, nextRunAt, timeZone);
      planned.quotaLeft = rule.dailyQuota ?? 0;
    } else {
      const posts = postsPerRun(rule);
      runs.push({
        automationId: automation.id,
        ruleId: rule.id,
        runAt: nextRunAt.toISOString(),
        posts,
        ready: takeDrafts(automation, posts, stock),
      });
      next = runAfter(rule, nextRunAt, timeZone);
      if (isQuota) {
        planned.quotaLeft--;
        const isNewDay = next && next >= startOfDay(nextRunAt, timeZone, 1);
        if (isNewDay) planned.quotaLeft = rule.dailyQuota ?? 0;
      }
    }

    if (next) planned.nextRunAt = next;
    else queue.shift();
  }
  return runs;
}

function takeDrafts(
  automation: PlannedRule['automation'],
  count: number,
  stock: DraftStock
): number {
  let taken = 0;
  let free = stock.fresh;
  if (automation.kind === 'subscription') {
    const staged = stock.staged.get(automation.id) ?? 0;
    taken = Math.min(count, staged);
    stock.staged.set(automation.id, staged - taken);
    free = stock.freshForSubscriptions;
  }
  const fresh = Math.min(count - taken, free);
  stock.fresh = Math.max(0, stock.fresh - fresh);
  stock.freshForSubscriptions = Math.max(0, stock.freshForSubscriptions - fresh);
  return taken + fresh;
}

/** The coming runs of all automations of an account, in order. */
export async function listUpcomingRuns(user: Account, limit: number): Promise<UpcomingRun[]> {
  const now = new Date();
  const timeZone = serverTimeZone();
  const automations = await prisma.automation.findMany({
    where: { userId: user.id, enabled: true },
    include: { scheduleRules: { where: { enabled: true }, orderBy: { priority: 'asc' } } },
  });
  const active = automations.filter((automation) => isActive(automation, user));
  if (active.length === 0) return [];

  const planned = await Promise.all(
    active.flatMap((automation) =>
      automation.scheduleRules.map(async (rule) => {
        const saved = nextRunOf(rule, true, now);
        if (!saved) return [];
        const nextRunAt = saved < now ? now : saved;
        const quotaLeft = await quotaLeftOn(rule, now, nextRunAt, timeZone);
        return [{ automation, rule, nextRunAt, quotaLeft }];
      })
    )
  );
  return simulateRuns(planned.flat(), await countDrafts(user.id, active), timeZone, limit);
}

async function quotaLeftOn(
  rule: AutomationScheduleRule,
  now: Date,
  runAt: Date,
  timeZone: string
): Promise<number> {
  const quota = rule.dailyQuota ?? 0;
  if (rule.type !== 'daily_quota' || runAt >= startOfDay(now, timeZone, 1)) return quota;
  const today = await prisma.automationExecutionLog.aggregate({
    where: { ruleId: rule.id, executedAt: { gte: startOfDay(now, timeZone) } },
    _sum: { scheduledCount: true },
  });
  return quota - (today._sum.scheduledCount ?? 0);
}

async function countDrafts(userId: string, automations: Automation[]): Promise<DraftStock> {
  const count = (where: Prisma.DeviationWhereInput) => prisma.deviation.count({ where });
  const subscriptions = automations.filter(
    ({ kind, subscriptionTierName }) => kind === 'subscription' && subscriptionTierName
  );
  const [fresh, freshForSubscriptions, staged] = await Promise.all([
    count(freshDrafts(userId, 'publishing')),
    count(freshDrafts(userId, 'subscription')),
    Promise.all(
      subscriptions.map(async (automation) => {
        const tierName = automation.subscriptionTierName!;
        const tierNames = automation.subscriptionTargetTierNames;
        const target = {
          userId,
          tierName,
          tierNames: canonicalizeSubscriptionTierNames(
            tierNames.length > 0 ? tierNames : [tierName],
            tierName
          ),
        };
        const isLive = !automation.subscriptionDryRun;
        const counts = await Promise.all([
          count(stagedDrafts(target, !isLive)),
          isLive ? count(uncheckedDrafts(target)) : 0,
        ]);
        return [automation.id, counts[0] + counts[1]] as const;
      })
    ),
  ]);
  return { fresh, freshForSubscriptions, staged: new Map(staged) };
}
