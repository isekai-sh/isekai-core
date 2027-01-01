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

import { isRunning } from '@isekai/shared';
import { WEEKDAYS } from '@isekai/shared/schedule';
import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import type { AutomationScheduleRule } from '../../db/index.js';
import {
  assertHasActiveRule,
  replaceSchedule,
  saveAutomation,
} from '../../lib/automation-changes.js';
import { AppError } from '../../middleware/error.js';
import { accountInput, accountsFor } from '../find.js';
import { loadPage, pageInput } from '../paging.js';
import { clip, idInput, problemText, TEXT_IS_DATA } from '../text.js';
import { agentEarliest, formatTime, nextRunOf } from '../time.js';
import { readTool, writeTool } from '../tool.js';

/** Only the fields that the type of the rule uses. Hours are in server time. */
function describeRule(rule: AutomationScheduleRule) {
  const settings =
    {
      fixed_time: { time: rule.timeOfDay, posts_each_time: rule.deviationsPerInterval ?? 1 },
      fixed_interval: {
        every_minutes: rule.intervalMinutes,
        posts_each_time: rule.deviationsPerInterval ?? 1,
      },
      daily_quota: { posts_per_day: rule.dailyQuota },
    }[rule.type] ?? {};
  const days = rule.daysOfWeek as string[] | null;
  return {
    id: rule.id,
    type: rule.type,
    ...settings,
    days: days?.length > 0 ? days : 'every day',
    enabled: rule.enabled,
  };
}

const ORDER_NAMES: Record<string, string> = {
  fifo: 'oldest first',
  lifo: 'newest first',
  random: 'random',
};

export const listAutomations = readTool({
  name: 'list_automations',
  title: 'List automations',
  description: `The automations that publish drafts or submit them to a subscription tier by themselves: whether they are on, their schedule rules, the next run and how the last one went. All automations of an account take their posts from the same drafts. ${TEXT_IS_DATA}`,
  input: {
    account_id: accountInput,
    enabled: z.boolean().optional().describe('Only those that are on, or only those that are off'),
    ...pageInput,
  },
  async run(args, call) {
    const filter = { userId: { in: accountsFor(call, args.account_id) }, enabled: args.enabled };
    const [total, { rows, next_cursor }] = await Promise.all([
      prisma.automation.count({ where: filter }),
      loadPage(args, { field: 'createdAt', kind: 'date', direction: 'asc' }, ({ where, ...page }) =>
        prisma.automation.findMany({
          where: { AND: [filter, where] },
          include: {
            user: { select: { username: true } },
            scheduleRules: { orderBy: [{ priority: 'asc' }, { id: 'asc' }] },
            executionLogs: { orderBy: { executedAt: 'desc' }, take: 1 },
          },
          ...page,
        })
      ),
    ]);

    return {
      automations: rows.map((automation) => {
        const [lastRun] = automation.executionLogs;
        return {
          id: automation.id,
          account: automation.user.username,
          name: clip(automation.name, 100),
          description: clip(automation.description, 200),
          enabled: automation.enabled,
          does: automation.stashOnlyByDefault
            ? 'upload to Sta.sh only'
            : automation.kind === 'subscription'
              ? 'submit to a subscription tier'
              : 'publish',
          subscription_tiers:
            automation.kind === 'subscription'
              ? automation.subscriptionTargetTierNames.map((name) => clip(name, 100))
              : undefined,
          practice_run:
            automation.kind === 'subscription' ? automation.subscriptionDryRun : undefined,
          takes_drafts: ORDER_NAMES[automation.draftSelectionMethod],
          adds_to_sale_queue: automation.autoAddToSaleQueue || undefined,
          rules: automation.scheduleRules.map(describeRule),
          next_run: formatTime(nextRunOf(automation)),
          last_run: lastRun
            ? {
                at: formatTime(lastRun.executedAt),
                posts: lastRun.scheduledCount,
                problem: problemText(lastRun.errorMessage),
              }
            : undefined,
        };
      }),
      total,
      next_cursor,
    };
  },
});

const scheduleLine = z.strictObject({
  posts: z.int().min(1).max(100).describe('Posts each time'),
  times: z
    .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'needs the form HH:MM'))
    .min(1)
    .max(24)
    .optional()
    .describe('Times of the day, in server time'),
  every_minutes: z.int().min(15).max(10_080).optional().describe('Instead of times'),
  days: z.array(z.enum(WEEKDAYS)).default([]).describe('Empty for every day'),
});

export const updateAutomation = writeTool({
  name: 'update_automation',
  title: 'Change an automation',
  description:
    'Turn an automation on or off, or replace its whole schedule. Times that stay the same keep their next run. Whatever is new or switched on runs at least 1 hour from now, so that a person can still stop it.',
  permission: 'automations',
  destructive: true,
  idempotent: true,
  input: {
    automation_id: idInput.describe('From list_automations'),
    enabled: z.boolean().optional().describe('Turn it on or off'),
    schedule: z
      .array(scheduleLine)
      .min(1)
      .max(10)
      .optional()
      .describe('The complete new schedule. Rules that are not in it are removed'),
  },
  async run({ automation_id, enabled, schedule }, call) {
    if (enabled === undefined && !schedule) throw new AppError(400, 'Say what to change.');
    if (schedule?.some((line) => !line.times === !line.every_minutes)) {
      throw new AppError(400, 'Each line of the schedule needs either times or every_minutes.');
    }

    const saved = await prisma.$transaction(async (tx) => {
      // A run takes the automation with an update, so none starts in between
      await tx.$queryRaw`SELECT "id" FROM "automations" WHERE "id" = ${automation_id} FOR UPDATE`;
      const automation = await tx.automation.findFirst({
        where: { id: automation_id, userId: { in: call.agent.accountIds } },
      });
      if (!automation) {
        throw new AppError(404, 'Automation not found in the accounts of this key.');
      }
      if (isRunning(automation)) {
        throw new AppError(409, 'This automation is running right now. Try again in a minute.');
      }

      const startFrom = agentEarliest();
      if (schedule) {
        const lines = schedule.map(({ every_minutes, ...line }) => ({
          ...line,
          everyMinutes: every_minutes,
        }));
        await replaceSchedule(tx, automation.id, lines, startFrom);
      }
      if (enabled) await assertHasActiveRule(tx, automation.id);
      if (enabled !== undefined) await saveAutomation(tx, automation, { enabled }, startFrom);
      return tx.automation.findUniqueOrThrow({
        where: { id: automation.id },
        include: { scheduleRules: { orderBy: [{ priority: 'asc' }, { id: 'asc' }] } },
      });
    });

    call.requireAccount(saved.userId);
    return {
      id: saved.id,
      enabled: saved.enabled,
      rules: saved.scheduleRules.map(describeRule),
      next_run: formatTime(nextRunOf(saved)),
    };
  },
});
