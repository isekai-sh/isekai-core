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

import type {
  Automation,
  AutomationRunReason,
  AutomationScheduleRule,
  Prisma,
  User,
} from '@prisma/client';
import { isOnTime, planRun, postsPerRun, type PlannedRun } from '../schedule.js';
import { RULE_ORDER } from './select-images.js';
import { dueBy } from './next-runs.js';

/**
 * Planned times of automations: claiming one, and writing down what became of each.
 *
 * A claim moves the rule to its next time and writes the log entry in one transaction, before any
 * image is taken. So a planned time runs at most once, also with two publishers or after a crash,
 * and every planned time has an entry: it ran, was skipped, or was missed.
 */

/** What is saved with a reason. People read it in History. */
export const REASON_TEXT = {
  paused: 'Posting was paused.',
  reconnect: 'DeviantArt had to be connected again.',
  server_off: 'The server was off.',
  interrupted: 'Isekai stopped in the middle of this run.',
} satisfies Partial<Record<AutomationRunReason, string>>;
export type SkipReason = 'paused' | 'reconnect';

type Account = Pick<User, 'postingPausedAt' | 'deviantArtAuthState'>;

/** Why nothing of an account goes out right now, or null. */
export function skipReason(account: Account): SkipReason | null {
  if (account.postingPausedAt) return 'paused';
  return account.deviantArtAuthState === 'active' ? null : 'reconnect';
}

/** What to do with the planned times of an automation that have passed. */
export interface DuePlan {
  /** Run or skip them. In order, each with its planned time */
  due: { rule: AutomationScheduleRule; slot: Date }[];
  missed: { rule: AutomationScheduleRule; times: Date[]; next: Date | null }[];
}

/**
 * After the server was off, only the latest time of the automation runs, if it was today. Running
 * all of them would send a burst. Times that are on time all run, also two in the same minute.
 */
export function planDue(rules: AutomationScheduleRule[], now: Date, timeZone: string): DuePlan {
  const plans = rules.map((rule) => ({
    rule,
    plan: planRun(rule, rule.nextRunAt!, now, timeZone),
  }));
  const latest = Math.max(...plans.map(({ plan }) => plan.slot.getTime()));
  const runs = ({ slot, isDue }: PlannedRun) =>
    isDue && (isOnTime(slot, now) || slot.getTime() === latest);

  const result: DuePlan = { due: [], missed: [] };
  for (const { rule, plan } of plans) {
    const isRun = runs(plan);
    const times = isRun ? plan.missed : [...plan.missed, plan.slot];
    if (times.length > 0) result.missed.push({ rule, times, next: isRun ? plan.slot : plan.next });
    if (isRun) result.due.push({ rule, slot: plan.slot });
  }
  result.due.sort((a, b) => a.slot.getTime() - b.slot.getTime()); // Stable, so rules keep their order
  return result;
}

/** Move a rule on, unless it was edited or another publisher did it. */
async function moveRule(
  tx: Prisma.TransactionClient,
  rule: AutomationScheduleRule,
  next: Date | null
): Promise<boolean> {
  const moved = await tx.automationScheduleRule.updateMany({
    where: {
      id: rule.id,
      enabled: true,
      nextRunAt: rule.nextRunAt,
      nextRunTimezone: rule.nextRunTimezone,
      updatedAt: rule.updatedAt,
      automation: { enabled: true },
    },
    data: { nextRunAt: next },
  });
  return moved.count === 1;
}

/** One log entry for all times that an automation has missed. */
export async function logMissed(
  tx: Prisma.TransactionClient,
  automationId: string,
  missed: DuePlan['missed'],
  now: Date,
  reason: 'server_off' | 'paused' = 'server_off'
): Promise<void> {
  const times: number[] = [];
  let requestedCount = 0;
  for (const { rule, times: own, next } of missed) {
    if (!(await moveRule(tx, rule, next))) continue;
    times.push(...own.map(Number));
    requestedCount += own.length * postsPerRun(rule);
  }
  if (times.length === 0) return;
  times.sort((a, b) => a - b);
  await tx.automationExecutionLog.create({
    data: {
      automationId,
      executedAt: now,
      plannedFor: new Date(times[0]),
      plannedUntil: times.length > 1 ? new Date(times.at(-1)!) : null,
      missedCount: times.length,
      requestedCount,
      outcome: 'missed',
      reasonCode: reason,
      errorMessage: REASON_TEXT[reason],
      ...(missed.length === 1 ? { ruleId: missed[0].rule.id } : {}),
    },
  });
}

/** A claimed run. Images are counted on its log entry in the transaction that takes them. */
export interface ClaimedRun {
  logId: string;
  count: number;
}

/**
 * Claim the planned time of a rule, which is its `nextRunAt`. A pause is saved before or after
 * this, never in between: both lock the account.
 *
 * @returns null if it is not to run: somebody else has it, or it is logged as skipped
 */
export async function claimRun(
  tx: Prisma.TransactionClient,
  automation: Pick<Automation, 'id' | 'userId'>,
  rule: AutomationScheduleRule,
  now: Date,
  timeZone: string
): Promise<ClaimedRun | null> {
  const account = await lockAccount(tx, automation.userId);
  const slot = rule.nextRunAt!;
  const { next } = planRun(rule, slot, now, timeZone);
  if (!account || !(await moveRule(tx, rule, next))) return null;

  const saved = await tx.automationScheduleOccurrence.createMany({
    data: [{ ruleId: rule.id, scheduledFor: slot, timezone: timeZone }],
    skipDuplicates: true,
  });
  if (saved.count === 0) return null;

  const skipped = skipReason(account);
  const count = postsPerRun(rule);
  const log = await tx.automationExecutionLog.create({
    data: {
      automationId: automation.id,
      ruleId: rule.id,
      triggeredByRuleType: rule.type,
      executedAt: now,
      plannedFor: slot,
      requestedCount: count,
      outcome: skipped ? 'skipped' : 'working',
      reasonCode: skipped,
      errorMessage: skipped && REASON_TEXT[skipped],
    },
  });
  return skipped ? null : { logId: log.id, count };
}

/** Wait until nobody changes the pause of an account, and keep it as it is until the end. */
export async function lockAccount(
  tx: Prisma.TransactionClient,
  userId: string
): Promise<Account | null> {
  await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR SHARE`;
  return tx.user.findUnique({
    where: { id: userId },
    select: { postingPausedAt: true, deviantArtAuthState: true },
  });
}

/**
 * Log the times up to `before` that no publisher has looked at yet as skipped. For the end of a
 * pause, in its transaction and while the account still counts as paused: otherwise they would
 * run right after it.
 */
export async function skipDueTimes(
  tx: Prisma.TransactionClient,
  userId: string,
  before: Date,
  timeZone: string
): Promise<void> {
  const due = { enabled: true, ...dueBy(before, timeZone) };
  const automations = await tx.automation.findMany({
    where: { userId, enabled: true, scheduleRules: { some: due } },
    include: { scheduleRules: { where: due, orderBy: RULE_ORDER } },
  });
  for (const automation of automations) {
    const plan = planDue(automation.scheduleRules, before, timeZone);
    await logMissed(tx, automation.id, plan.missed, before, 'paused');
    const rules = await tx.automationScheduleRule.findMany({
      where: { id: { in: plan.due.map(({ rule }) => rule.id) }, ...due },
      orderBy: RULE_ORDER,
    });
    for (const rule of rules) await claimRun(tx, automation, rule, before, timeZone);
  }
}
