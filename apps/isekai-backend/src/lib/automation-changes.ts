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

/** Writing the settings of an automation. Only what changed is written. All in a transaction. */

import { isDeepStrictEqual } from 'node:util';
import { canonicalizeSubscriptionTierNames, startRule } from '@isekai/shared';
import type { AutomationInput, ScheduleLine } from '@isekai/shared/api';
import { serverTimeZone } from '@isekai/shared/env';
import { Prisma } from '../db/index.js';
import type { Automation, AutomationScheduleRule } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { ALWAYS_FIELDS, FILL_FIELDS, timeOfRule, type RuleTime } from './automation-input.js';

type Tx = Prisma.TransactionClient;

const daysToSave = ({ days }: RuleTime) => (days.length > 0 ? days : Prisma.DbNull);

const fieldsOf = (wanted: RuleTime) => ({
  type: wanted.time === undefined ? 'fixed_interval' : 'fixed_time',
  timeOfDay: wanted.time ?? null,
  intervalMinutes: wanted.everyMinutes ?? null,
  deviationsPerInterval: wanted.posts,
  daysOfWeek: daysToSave(wanted),
});

/** Takes pairs out of both lists for as long as there are any. */
function takePairs<A, B>(left: A[], right: B[], fits: (a: A, b: B) => boolean): [A, B][] {
  const pairs: [A, B][] = [];
  for (const a of [...left]) {
    const index = right.findIndex((b) => fits(a, b));
    if (index < 0) continue;
    pairs.push([a, right[index]]);
    left.splice(left.indexOf(a), 1);
    right.splice(index, 1);
  }
  return pairs;
}

/**
 * Give an automation exactly these times. One that stays the same keeps its row and its next run,
 * so saving the same schedule again changes nothing. One that changes starts after `startFrom`.
 * Rules the app does not show, because they are switched off, stay as they are.
 *
 * @param mayKeepRun false: a time that takes other numbers of posts also starts after `startFrom`
 */
export async function replaceSchedule(
  tx: Tx,
  automationId: string,
  lines: ScheduleLine[],
  { startFrom, mayKeepRun }: { startFrom: Date; mayKeepRun: boolean }
): Promise<void> {
  const rows = await tx.automationScheduleRule.findMany({ where: { automationId } });
  const existing = rows.flatMap((rule) => {
    const time = timeOfRule(rule);
    return time ? [{ rule, time }] : [];
  });
  const wanted = lines.flatMap(({ posts, days, times, everyMinutes }): RuleTime[] =>
    everyMinutes
      ? [{ posts, days, everyMinutes }]
      : (times ?? []).map((time) => ({ posts, days, time }))
  );
  const start = async (rule: AutomationScheduleRule) =>
    tx.automationScheduleRule.update({
      where: { id: rule.id },
      data: await startRule(tx, rule, startFrom, serverTimeZone()),
    });

  takePairs(existing, wanted, ({ time }, other) => isDeepStrictEqual(time, other));

  const withOtherNumber = takePairs(existing, wanted, ({ time }, other) =>
    isDeepStrictEqual({ ...time, posts: 0 }, { ...other, posts: 0 })
  );
  for (const [{ rule }, { posts }] of withOtherNumber) {
    const saved = await tx.automationScheduleRule.update({
      where: { id: rule.id },
      data: { deviationsPerInterval: posts },
    });
    if (!mayKeepRun && (!saved.nextRunAt || saved.nextRunAt < startFrom)) await start(saved);
  }

  // The rest of a kind keeps its row, so an interval goes on from its last run
  const moved = takePairs(
    existing,
    wanted,
    ({ time }, other) => (time.time === undefined) === (other.time === undefined)
  );
  for (const [{ rule }, time] of moved) {
    await start(
      await tx.automationScheduleRule.update({ where: { id: rule.id }, data: fieldsOf(time) })
    );
  }

  for (const { rule } of existing) {
    await tx.automationScheduleRule.delete({ where: { id: rule.id } });
  }
  // At the same minute they run in the order of the page
  let priority = Math.max(-1, ...rows.map((rule) => rule.priority));
  for (const time of wanted) {
    priority++;
    await start(
      await tx.automationScheduleRule.create({
        data: { automationId, priority, ...fieldsOf(time) },
      })
    );
  }
}

const METHODS = { oldest: 'fifo', newest: 'lifo', random: 'random' };

type Settings = Omit<Prisma.AutomationUncheckedCreateInput, 'userId'>;

/** The main tier is part of the jobs that exist already, so it stays for as long as it is used. */
function audienceFields(
  audience: AutomationInput['audience'],
  saved?: Pick<Automation, 'subscriptionTierId' | 'subscriptionTierName'>
) {
  if (audience.type === 'everyone') {
    return {
      kind: 'publishing',
      subscriptionTierId: null,
      subscriptionTierName: null,
      subscriptionTargetTierNames: [],
    } as const;
  }
  const isMainKept = audience.tiers.includes(saved?.subscriptionTierName ?? '');
  const main = isMainKept ? saved!.subscriptionTierName! : audience.tiers[0];
  return {
    kind: 'subscription',
    subscriptionTierId: isMainKept ? saved!.subscriptionTierId : null,
    subscriptionTierName: main,
    subscriptionTargetTierNames: canonicalizeSubscriptionTierNames(audience.tiers, main),
  } as const;
}

/**
 * The columns of the settings that are not as they were. Everything for a new automation.
 * `on` is not among them.
 */
export function changedSettings(
  input: AutomationInput,
  before?: { input: AutomationInput; automation: Automation }
): Settings {
  const isChanged = (field: keyof AutomationInput) =>
    !isDeepStrictEqual(input[field], before?.input[field]);
  return {
    ...(isChanged('name') && { name: input.name }),
    ...(isChanged('audience') && audienceFields(input.audience, before?.automation)),
    ...(isChanged('takes') && { draftSelectionMethod: METHODS[input.takes] }),
    ...(isChanged('lateByUpTo') && {
      jitterMinSeconds: 0,
      jitterMaxSeconds: input.lateByUpTo * 60,
    }),
    ...(isChanged('privateOnly') && { stashOnlyByDefault: input.privateOnly }),
    ...(isChanged('savedPriceId') && {
      autoAddToSaleQueue: input.savedPriceId !== null,
      saleQueuePresetId: input.savedPriceId,
    }),
  } as Settings;
}

/** A price that was deleted is only kept for past sales. */
export async function assertSavedPrice(tx: Tx, userId: string, id: string): Promise<void> {
  const found = await tx.pricePreset.count({ where: { id, userId, archivedAt: null } });
  if (found > 0) return;
  const message = 'This saved price was deleted. Choose another one';
  throw new AppError(400, message, { fields: { savedPriceId: message } });
}

/** Saves "Fill in when missing" and "Always set". */
export async function saveValues(
  tx: Tx,
  automationId: string,
  input: Pick<AutomationInput, 'fillIn' | 'always'>,
  before: Pick<AutomationInput, 'fillIn' | 'always'> = { fillIn: {}, always: {} }
): Promise<void> {
  const save = async (
    fieldName: string,
    wanted: { value: Prisma.InputJsonValue; replace: boolean } | undefined
  ) => {
    if (!wanted) {
      await tx.automationDefaultValue.deleteMany({ where: { automationId, fieldName } });
      return;
    }
    const data = { value: wanted.value, applyIfEmpty: !wanted.replace };
    await tx.automationDefaultValue.upsert({
      where: { automationId_fieldName: { automationId, fieldName } },
      create: { automationId, fieldName, ...data },
      update: data,
    });
  };

  for (const field of Object.keys(FILL_FIELDS) as (keyof typeof FILL_FIELDS)[]) {
    if (isDeepStrictEqual(input.fillIn[field], before.fillIn[field])) continue;
    await save(FILL_FIELDS[field].name, input.fillIn[field]);
  }
  for (const field of Object.keys(ALWAYS_FIELDS) as (keyof typeof ALWAYS_FIELDS)[]) {
    const value = input.always[field];
    if (value === before.always[field]) continue;
    await save(ALWAYS_FIELDS[field], value === undefined ? undefined : { value, replace: true });
  }
}
