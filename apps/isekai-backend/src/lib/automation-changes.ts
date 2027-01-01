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

/** Changes to automations and their schedule, for the routes and the agent tools. */

import { startAutomation, startRule } from '@isekai/shared';
import { serverTimeZone } from '@isekai/shared/env';
import { WEEKDAYS } from '@isekai/shared/schedule';
import { Prisma } from '../db/index.js';
import type { Automation, AutomationScheduleRule } from '../db/index.js';
import { AppError } from '../middleware/error.js';

type Tx = Prisma.TransactionClient;

export async function assertHasActiveRule(
  db: Pick<Tx, 'automationScheduleRule'>,
  automationId: string
): Promise<void> {
  const count = await db.automationScheduleRule.count({ where: { automationId, enabled: true } });
  if (count === 0) {
    throw new AppError(400, 'Cannot enable automation without at least one active schedule rule');
  }
}

/**
 * Save changes. What an automation missed while it was off is not run when it is switched on.
 *
 * @param startFrom no run before this time if it is switched on now
 */
export async function saveAutomation(
  tx: Tx,
  automation: Pick<Automation, 'id' | 'enabled'>,
  data: Prisma.AutomationUpdateInput,
  startFrom = new Date()
): Promise<Automation> {
  const saved = await tx.automation.update({ where: { id: automation.id }, data });
  if (saved.enabled && !automation.enabled) {
    await startAutomation(tx, saved.id, startFrom, serverTimeZone());
  }
  return saved;
}

/** Add a rule with its first run after `startFrom`. */
export async function createRule(
  tx: Tx,
  data: Prisma.AutomationScheduleRuleUncheckedCreateInput,
  startFrom = new Date()
): Promise<AutomationScheduleRule> {
  const created = await tx.automationScheduleRule.create({ data });
  return tx.automationScheduleRule.update({
    where: { id: created.id },
    data: await startRule(tx, created, startFrom, serverTimeZone()),
  });
}

/** Posts at certain times of the day, or every so many minutes. No days means every day. */
export interface ScheduleLine {
  posts: number;
  times?: string[];
  everyMinutes?: number;
  days: string[];
}

type RuleFields = Pick<
  AutomationScheduleRule,
  'type' | 'timeOfDay' | 'intervalMinutes' | 'deviationsPerInterval'
> & { days: string[] };

function rulesOf({ posts, times, everyMinutes, days }: ScheduleLine): RuleFields[] {
  const chosen = WEEKDAYS.filter((day) => days.includes(day));
  const common = {
    deviationsPerInterval: posts,
    days: chosen.length === WEEKDAYS.length ? [] : chosen,
  };
  if (everyMinutes) {
    return [{ ...common, type: 'fixed_interval', timeOfDay: null, intervalMinutes: everyMinutes }];
  }
  return (times ?? []).map((time) => ({
    ...common,
    type: 'fixed_time',
    timeOfDay: time,
    intervalMinutes: null,
  }));
}

const keyOf = (rule: RuleFields) =>
  JSON.stringify([
    rule.type,
    rule.timeOfDay?.padStart(5, '0'),
    rule.intervalMinutes,
    rule.deviationsPerInterval ?? 1,
    WEEKDAYS.filter((day) => rule.days.length === 0 || rule.days.includes(day)),
  ]);

/**
 * Give an automation exactly these times. A rule that stays the same keeps its row and its next
 * run, so sending the same schedule again changes nothing.
 */
export async function replaceSchedule(
  tx: Tx,
  automationId: string,
  lines: ScheduleLine[],
  startFrom: Date
): Promise<void> {
  const existing = await tx.automationScheduleRule.findMany({ where: { automationId } });
  const wanted = new Map(lines.flatMap(rulesOf).map((rule) => [keyOf(rule), rule]));

  for (const rule of existing) {
    const days = Array.isArray(rule.daysOfWeek) ? rule.daysOfWeek.map(String) : [];
    const isKept = rule.enabled && wanted.delete(keyOf({ ...rule, days }));
    if (!isKept) await tx.automationScheduleRule.delete({ where: { id: rule.id } });
  }
  for (const { days, ...fields } of wanted.values()) {
    const daysOfWeek = days.length > 0 ? days : Prisma.DbNull;
    await createRule(tx, { automationId, ...fields, daysOfWeek }, startFrom);
  }
}
