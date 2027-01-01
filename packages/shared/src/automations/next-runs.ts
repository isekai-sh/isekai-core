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

import type { AutomationScheduleRule, Prisma } from '@prisma/client';
import { firstRun, type LastRun } from '../schedule.js';

/**
 * The saved next run of a rule.
 *
 * It is saved together with the timezone it was calculated in and only counts in that zone. After
 * the server's zone has changed, it is calculated again from the hours on the rule, as for a rule
 * that never had one.
 */

type SavedRun = Pick<AutomationScheduleRule, 'nextRunAt' | 'nextRunTimezone'>;
type Rule = Pick<
  AutomationScheduleRule,
  'id' | 'automationId' | 'type' | 'timeOfDay' | 'intervalMinutes' | 'daysOfWeek'
>;

/** Filter for what has no next run in this zone. */
export function withoutNextRun(timeZone: string) {
  return {
    OR: [{ nextRunAt: null }, { nextRunTimezone: null }, { nextRunTimezone: { not: timeZone } }],
  };
}

/** Filter for what should have run by now. */
export function dueBy(now: Date, timeZone: string) {
  return { nextRunAt: { lte: now }, nextRunTimezone: timeZone };
}

/** The saved next run, or null if it has to be calculated. */
export function savedNextRun(saved: SavedRun, timeZone: string): Date | null {
  return saved.nextRunTimezone === timeZone ? saved.nextRunAt : null;
}

async function lastRunOf(db: Prisma.TransactionClient, rule: Rule): Promise<LastRun | null> {
  const slot = await db.automationScheduleOccurrence.findFirst({
    where: { ruleId: rule.id },
    orderBy: { scheduledFor: 'desc' },
  });
  // Before the server had a timezone, everything ran in UTC
  if (slot) return { at: slot.scheduledFor, timeZone: slot.timezone ?? 'UTC' };

  // Older versions only logged these runs, by type
  const log = await db.automationExecutionLog.findFirst({
    where: { automationId: rule.automationId, ruleId: null, triggeredByRuleType: rule.type },
    orderBy: { executedAt: 'desc' },
  });
  return log && { at: log.executedAt, timeZone: 'UTC' };
}

/** The fields to save on a rule that is new, was edited or switched on, or has no next run. */
export async function startRule(
  db: Prisma.TransactionClient,
  rule: Rule,
  now: Date,
  timeZone: string
) {
  return {
    nextRunAt: firstRun(rule, now, timeZone, await lastRunOf(db, rule)),
    nextRunTimezone: timeZone,
  };
}

/** Start all rules of an automation that is switched on. What it missed while off is not run. */
export async function startAutomation(
  db: Prisma.TransactionClient,
  automationId: string,
  now: Date,
  timeZone: string
): Promise<void> {
  const rules = await db.automationScheduleRule.findMany({ where: { automationId } });
  for (const rule of rules) {
    await db.automationScheduleRule.update({
      where: { id: rule.id },
      data: await startRule(db, rule, now, timeZone),
    });
  }
}

/** A run that has held its automation this long has crashed. */
export const AUTOMATION_LOCK_MS = 5 * 60 * 1000;

/** Filter for automations that can be locked for a run: free, or held by one that crashed. */
export function notRunning(now = new Date()) {
  return {
    OR: [
      { isExecuting: false },
      { lastExecutionLock: null },
      { lastExecutionLock: { lt: new Date(now.getTime() - AUTOMATION_LOCK_MS) } },
    ],
  };
}

export function isRunning(
  automation: { isExecuting: boolean; lastExecutionLock: Date | null },
  now = new Date()
): boolean {
  const { isExecuting, lastExecutionLock: lock } = automation;
  return isExecuting && lock !== null && now.getTime() - lock.getTime() <= AUTOMATION_LOCK_MS;
}
