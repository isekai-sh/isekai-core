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
import { forecast, savedNextRun } from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import { firstRun } from '@isekai/shared/schedule';
import { prisma } from '../db/index.js';
import type { Automation, AutomationScheduleRule, User } from '../db/index.js';

/** For the old routes of automations, and goes with them. `lib/forecast.ts` replaces it. */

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

/** The coming runs of all automations of an account, in order. */
export async function listUpcomingRuns(user: Account, limit: number): Promise<UpcomingRun[]> {
  const now = new Date();
  const { runs } = await forecast(prisma, user.id, {
    now,
    to: new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000),
    timeZone: serverTimeZone(),
    withoutLasts: true,
    isEnough: (found) => found.length >= limit,
  });
  return runs
    .filter(({ skipped }) => !skipped)
    .map(({ automation, ruleId, at, wanted, available }) => ({
      automationId: automation.id,
      ruleId,
      runAt: at.toISOString(),
      posts: wanted,
      ready: available,
    }));
}
