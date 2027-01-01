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

import type { AutomationInput, AutomationUpdate, ScheduleLine } from '@isekai/shared/api';
import {
  automationSentence,
  MAX_LINES,
  MAX_POSTS,
  MAX_TIMES,
} from '@isekai/shared/automation-text';
import { WEEKDAYS } from '@isekai/shared/schedule';
import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import { assertStillAllowed } from '../../lib/agent-access.js';
import { inputOf, withParts } from '../../lib/automation-input.js';
import {
  getSettings,
  setAutomationOn,
  updateAutomation as saveAutomation,
  type SaveOptions,
} from '../../lib/automation-service.js';
import { automationStatuses, type AutomationStatus } from '../../lib/forecast.js';
import { reasonOf } from '../../lib/run-history.js';
import { AppError } from '../../middleware/error.js';
import { accountInput, accountsFor } from '../find.js';
import { loadPage, pageInput } from '../paging.js';
import { clip, idInput, TEXT_IS_DATA } from '../text.js';
import { agentEarliest, formatTime } from '../time.js';
import { readTool, writeTool } from '../tool.js';

/** The same form that update_automation takes. */
const describeLine = ({ posts, times, everyMinutes, days }: ScheduleLine) => ({
  posts,
  times,
  every_minutes: everyMinutes,
  days,
});

const asDate = (time: string | null | undefined) => (time ? new Date(time) : null);

/** Whether it will really post. "enabled" alone does not say that. */
function describeStatus(isOn: boolean, status: Omit<AutomationStatus, 'nextAt'> | undefined) {
  if (!isOn) return { status: 'off' };
  const { block, warning } = status ?? {};
  if (!block) return { status: 'on', warning: clip(warning, 300) };
  return {
    status: block.reason === 'paused' ? 'paused' : 'cannot_post',
    reason: clip(block.text, 300),
  };
}

const describeSettings = (input: AutomationInput) => ({
  enabled: input.on,
  does: clip(automationSentence(input), 1500),
  for:
    input.audience.type === 'everyone'
      ? 'everyone'
      : { subscribers_of: input.audience.tiers.map((name) => clip(name, 100)) },
  takes: input.takes === 'random' ? 'random' : `${input.takes} first`,
  only_private_uploads: input.privateOnly || undefined,
  puts_up_for_sale: input.savedPriceId !== null || undefined,
  schedule: input.schedule.map(describeLine),
});

export const listAutomations = readTool({
  name: 'list_automations',
  title: 'List automations',
  description: `The automations that publish Ready images, or send them to subscribers, by themselves: what each does in one sentence, its schedule, whether it can post right now and why not, the next run and how the last one went. All automations of an account take their posts from the same images. ${TEXT_IS_DATA}`,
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
            ...withParts,
            user: { select: { username: true } },
            executionLogs: { orderBy: [{ plannedFor: 'desc' }, { id: 'desc' }], take: 1 },
          },
          ...page,
        })
      ),
    ]);
    const userIds = [...new Set(rows.map(({ userId }) => userId))];
    const statuses = new Map(
      (await Promise.all(userIds.map(automationStatuses))).flatMap((found) => [...found])
    );

    return {
      automations: rows.map((automation) => {
        const [lastRun] = automation.executionLogs;
        const status = statuses.get(automation.id);
        return {
          id: automation.id,
          account: automation.user.username,
          name: clip(automation.name, 100),
          ...describeSettings(inputOf(automation)),
          ...describeStatus(automation.enabled, status),
          notice: clip(automation.notice, 300),
          next_run: formatTime(asDate(status?.nextAt)),
          last_run: lastRun
            ? {
                at: formatTime(lastRun.plannedFor),
                wanted: lastRun.requestedCount ?? undefined,
                posts: lastRun.scheduledCount,
                missed_runs: lastRun.missedCount || undefined,
                problem: reasonOf(lastRun)?.text,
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
  posts: z.int().min(1).max(MAX_POSTS).describe('Posts each time'),
  times: z
    .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'needs the form HH:MM'))
    .min(1)
    .max(MAX_TIMES)
    .optional()
    .describe('Times of the day, in server time'),
  every_minutes: z.int().min(15).max(10_080).optional().describe('Instead of times'),
  days: z.array(z.enum(WEEKDAYS)).default([]).describe('Empty for every day'),
});

export const updateAutomation = writeTool({
  name: 'update_automation',
  title: 'Change an automation',
  description:
    'Turn an automation on or off, or replace its whole schedule. Times that stay the same keep their next run. Whatever is new, changed or switched on runs at least 1 hour from now, so that a person can still stop it. Turning it off always works.',
  permission: 'automations',
  destructive: true,
  idempotent: true,
  input: {
    automation_id: idInput.describe('From list_automations'),
    enabled: z.boolean().optional().describe('Turn it on or off'),
    schedule: z
      .array(scheduleLine)
      .min(1)
      .max(MAX_LINES)
      .optional()
      .describe('The complete new schedule. Times that are not in it are removed'),
  },
  async run({ automation_id, enabled, schedule }, call) {
    if (enabled === undefined && !schedule) throw new AppError(400, 'Say what to change.');
    if (schedule?.some((line) => !line.times === !line.every_minutes)) {
      throw new AppError(400, 'Each line of the schedule needs either times or every_minutes.');
    }
    const found = await prisma.automation.findFirst({
      where: { id: automation_id, userId: { in: call.agent.accountIds } },
      select: { userId: true },
    });
    if (!found) throw new AppError(404, 'Automation not found in the accounts of this key.');
    const { userId } = found;
    call.requireAccount(userId);

    const options: SaveOptions = {
      startFrom: agentEarliest(),
      // A person may have stopped the key meanwhile
      before: async (tx) => {
        const access = { permission: 'automations', accountId: userId } as const;
        await assertStillAllowed(tx, call.agent.keyId, access);
      },
    };
    const saved = schedule
      ? await saveAutomation(
          userId,
          automation_id,
          withSchedule(await getSettings(userId, automation_id), schedule, enabled),
          options
        )
      : await setAutomationOn(userId, automation_id, enabled, options);
    return {
      id: saved.id,
      ...describeSettings(saved),
      ...describeStatus(saved.on, saved),
      next_run: formatTime(asDate(saved.nextAt)),
    };
  },
});

const withSchedule = (
  settings: AutomationUpdate,
  schedule: z.output<typeof scheduleLine>[],
  on = settings.on
): AutomationUpdate => ({
  ...settings,
  on,
  schedule: schedule.map(({ posts, times, every_minutes, days }) => ({
    posts,
    days,
    ...(times ? { times: [...new Set(times)] } : { everyMinutes: every_minutes }),
  })),
});
