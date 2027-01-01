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

/** Everything people and agents do with automations. The routes and the MCP tools use it. */
import { isDeepStrictEqual } from 'node:util';
import { isRunning, startAutomation } from '@isekai/shared';
import type {
  AutomationInput,
  AutomationPreview,
  AutomationRow,
  AutomationUpdate,
  PreviewInput,
  RunNowResult,
} from '@isekai/shared/api';
import { automationProblems, automationSentence } from '@isekai/shared/automation-text';
import { serverTimeZone } from '@isekai/shared/env';
import { Prisma, prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import {
  assertSavedPrice,
  changedSettings,
  replaceSchedule,
  saveValues,
} from './automation-changes.js';
import {
  cleanDays,
  cleanTime,
  inputOf,
  versionOf,
  withParts,
  type AutomationRecord,
} from './automation-input.js';
import { automationStatuses, previewAutomation } from './forecast.js';
import { assertNotPaused } from './pause.js';
import { lastRuns } from './run-history.js';

type Tx = Prisma.TransactionClient;

export interface SaveOptions {
  /** Runs first in the transaction of the save. Throwing cancels it. For checks of agent keys. */
  before?: (tx: Tx) => Promise<void>;
  /** Nothing that is new, changed or switched on runs before this time. Now if left out. */
  startFrom?: Date;
}

const notFound = () =>
  new AppError(404, 'This automation was not found. It may have been deleted.');

async function rowsOf(userId: string, automations: AutomationRecord[]): Promise<AutomationRow[]> {
  if (automations.length === 0) return [];
  const ids = automations.map(({ id }) => id);
  const [statuses, last] = await Promise.all([automationStatuses(userId), lastRuns(userId, ids)]);
  return automations.map((automation) => {
    const input = inputOf(automation);
    const status = statuses.get(automation.id);
    return {
      ...input,
      id: automation.id,
      sentence: automationSentence(input),
      block: status?.block ?? null,
      warning: status?.warning ?? null,
      nextAt: status?.nextAt ?? null,
      last: last.get(automation.id) ?? null,
      notice: automation.notice,
      version: versionOf(input),
    };
  });
}

/** Those that are on first, by their next time. */
export async function listAutomations(userId: string): Promise<AutomationRow[]> {
  const automations = await prisma.automation.findMany({ where: { userId }, include: withParts });
  const rows = await rowsOf(userId, automations);
  // "9" comes after every date
  const time = ({ nextAt }: AutomationRow) => nextAt ?? '9';
  return rows.sort(
    (a, b) =>
      Number(b.on) - Number(a.on) ||
      time(a).localeCompare(time(b)) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id)
  );
}

/** Throws a 404 for one that is not of the account. So do all below. */
export async function getAutomation(userId: string, id: string): Promise<AutomationRow> {
  const automation = await prisma.automation.findFirst({
    where: { id, userId },
    include: withParts,
  });
  if (!automation) throw notFound();
  return (await rowsOf(userId, [automation]))[0];
}

/** Only the settings, for a change that starts from them. */
export async function getSettings(userId: string, id: string): Promise<AutomationUpdate> {
  const automation = await prisma.automation.findFirst({
    where: { id, userId },
    include: withParts,
  });
  if (!automation) throw notFound();
  const input = inputOf(automation);
  return { ...input, version: versionOf(input) };
}

/** Work on an automation that neither a run nor another save changes meanwhile. */
function change<T>(
  userId: string,
  id: string,
  before: SaveOptions['before'],
  work: (tx: Tx, automation: AutomationRecord) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await before?.(tx);
    // A run takes the automation with an update, so none starts in between
    await tx.$queryRaw`SELECT "id" FROM "automations" WHERE "id" = ${id} FOR UPDATE`;
    const automation = await tx.automation.findFirst({ where: { id, userId }, include: withParts });
    if (!automation) throw notFound();
    return work(tx, automation);
  });
}

function assertNotRunning(automation: AutomationRecord): void {
  if (!isRunning(automation)) return;
  throw new AppError(409, 'This automation is running right now. Try again in a minute.', {
    code: 'automation_busy',
  });
}

/** The same settings in the form they are saved in. */
function clean(input: AutomationInput): AutomationInput {
  const { audience, schedule } = input;
  return {
    ...input,
    name: input.name.trim(),
    audience:
      audience.type === 'subscribers'
        ? { ...audience, tiers: audience.tiers.map((tier) => tier.trim()) }
        : audience,
    schedule: schedule.map(({ posts, times, everyMinutes, days }) => ({
      posts,
      days: cleanDays(days),
      ...(times && { times: times.map(cleanTime).sort() }),
      ...(everyMinutes !== undefined && { everyMinutes }),
    })),
  };
}

function assertValid(input: AutomationInput, saved?: AutomationInput): void {
  const fields = automationProblems(input, saved);
  const [message] = Object.values(fields);
  if (message) throw new AppError(400, message, { fields });
}

/** A run that was asked for and has not begun will not begin any more. */
async function cancelRunNow(tx: Tx, { runNowLogId }: AutomationRecord) {
  if (!runNowLogId) return {};
  await tx.automationExecutionLog.updateMany({
    where: { id: runNowLogId, outcome: 'working', scheduledCount: 0 },
    data: {
      outcome: 'skipped',
      reasonCode: 'other',
      errorMessage: 'It was turned off before it began.',
    },
  });
  return { runNowPosts: null, runNowLogId: null };
}

/** Switches it, and lets its times start in the future: what it missed while off is not run. */
async function saveOn(
  tx: Tx,
  automation: AutomationRecord,
  on: boolean,
  startFrom: Date
): Promise<void> {
  if (automation.enabled === on) return;
  const cancelled = on ? {} : await cancelRunNow(tx, automation);
  // A notice says that it is off, or how its times changed. Turning it on answers both.
  const data = { enabled: on, ...cancelled, ...(on && { notice: null }) };
  await tx.automation.update({ where: { id: automation.id }, data });
  if (on) await startAutomation(tx, automation.id, startFrom, serverTimeZone());
}

const nextSortOrder = async (tx: Tx, userId: string) => {
  const last = await tx.automation.findFirst({
    where: { userId },
    orderBy: { sortOrder: 'desc' },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? 0) + 1;
};

export async function createAutomation(
  userId: string,
  input: AutomationInput,
  { before, startFrom = new Date() }: SaveOptions = {}
): Promise<AutomationRow> {
  const wanted = clean(input);
  assertValid(wanted);
  const id = await prisma.$transaction(async (tx) => {
    await before?.(tx);
    if (wanted.savedPriceId) await assertSavedPrice(tx, userId, wanted.savedPriceId);
    const created = await tx.automation.create({
      data: {
        ...changedSettings(wanted),
        userId,
        enabled: wanted.on,
        sortOrder: await nextSortOrder(tx, userId),
      },
    });
    await replaceSchedule(tx, created.id, wanted.schedule, { startFrom, mayKeepRun: true });
    await saveValues(tx, created.id, wanted);
    return created.id;
  });
  return getAutomation(userId, id);
}

/**
 * Replaces the whole automation in one transaction. Times that did not change keep their row and
 * their next run. Throws the 409s `changed` and `automation_busy`.
 */
export async function updateAutomation(
  userId: string,
  id: string,
  { version, ...input }: AutomationUpdate,
  { before, startFrom }: SaveOptions = {}
): Promise<AutomationRow> {
  const wanted = clean(input);
  const isChangedElsewhere = await change(userId, id, before, async (tx, automation) => {
    const saved = inputOf(automation);
    // Saving the same twice is no conflict, also if the first answer was lost
    if (versionOf(saved) !== version && !isDeepStrictEqual(clean(saved), wanted)) return true;
    assertValid(wanted, saved);
    assertNotRunning(automation);

    if (wanted.savedPriceId && wanted.savedPriceId !== saved.savedPriceId) {
      await assertSavedPrice(tx, userId, wanted.savedPriceId);
    }
    const data = {
      ...changedSettings(wanted, { input: saved, automation }),
      ...(automation.notice && { notice: null }),
    };
    if (Object.keys(data).length > 0) await tx.automation.update({ where: { id }, data });

    const from = startFrom ?? new Date();
    if (!isDeepStrictEqual(wanted.schedule, saved.schedule)) {
      await replaceSchedule(tx, id, wanted.schedule, { startFrom: from, mayKeepRun: !startFrom });
    }
    await saveValues(tx, id, wanted, saved);
    await saveOn(tx, automation, wanted.on, from);
    return false;
  });
  const automation = await getAutomation(userId, id);
  if (isChangedElsewhere) {
    throw new AppError(409, 'This automation was changed somewhere else in the meantime.', {
      code: 'changed',
      automation,
    });
  }
  return automation;
}

/** Turning it off always works, also during a run: it is how people stop it. */
export async function setAutomationOn(
  userId: string,
  id: string,
  on: boolean,
  { before, startFrom = new Date() }: SaveOptions = {}
): Promise<AutomationRow> {
  await change(userId, id, before, async (tx, automation) => {
    const saved = inputOf(automation);
    if (on) assertValid({ ...saved, on }, saved);
    await saveOn(tx, automation, on, startFrom);
  });
  return getAutomation(userId, id);
}

const MAX_NAME = 100;

/** "Daily gallery (copy)", then "Daily gallery (copy 2)" */
function nameOfCopy(name: string, taken: ReadonlySet<string>): string {
  const base = name.replace(/ \(copy( \d+)?\)$/, '');
  for (let number = 1; ; number++) {
    const ending = number === 1 ? ' (copy)' : ` (copy ${number})`;
    const copy = base.slice(0, MAX_NAME - ending.length) + ending;
    if (!taken.has(copy)) return copy;
  }
}

/** The copy is off. */
export async function duplicateAutomation(userId: string, id: string): Promise<AutomationRow> {
  const copyId = await change(userId, id, undefined, async (tx, source) => {
    const others = await tx.automation.findMany({ where: { userId }, select: { name: true } });
    const copy = await tx.automation.create({
      data: {
        userId,
        name: nameOfCopy(source.name, new Set(others.map(({ name }) => name))),
        description: source.description,
        color: source.color,
        icon: source.icon,
        enabled: false,
        kind: source.kind,
        draftSelectionMethod: source.draftSelectionMethod,
        stashOnlyByDefault: source.stashOnlyByDefault,
        subscriptionTierId: source.subscriptionTierId,
        subscriptionTierName: source.subscriptionTierName,
        subscriptionTargetTierNames: source.subscriptionTargetTierNames,
        jitterMinSeconds: source.jitterMinSeconds,
        jitterMaxSeconds: source.jitterMaxSeconds,
        autoAddToSaleQueue: source.autoAddToSaleQueue,
        saleQueuePresetId: source.saleQueuePresetId,
        sortOrder: await nextSortOrder(tx, userId),
      },
    });
    await tx.automationScheduleRule.createMany({
      data: source.scheduleRules.map((rule) => ({
        automationId: copy.id,
        type: rule.type,
        timeOfDay: rule.timeOfDay,
        intervalMinutes: rule.intervalMinutes,
        deviationsPerInterval: rule.deviationsPerInterval,
        dailyQuota: rule.dailyQuota,
        daysOfWeek: rule.daysOfWeek ?? Prisma.DbNull,
        priority: rule.priority,
        enabled: rule.enabled,
        // Sorts the times like those of the source
        createdAt: rule.createdAt,
      })),
    });
    await tx.automationDefaultValue.createMany({
      data: source.defaultValues.map(({ fieldName, value, applyIfEmpty }) => ({
        automationId: copy.id,
        fieldName,
        value: value ?? Prisma.JsonNull,
        applyIfEmpty,
      })),
    });
    return copy.id;
  });
  return getAutomation(userId, copyId);
}

export async function deleteAutomation(userId: string, id: string): Promise<void> {
  await change(userId, id, undefined, async (tx, automation) => {
    assertNotRunning(automation);
    await tx.automation.delete({ where: { id } });
  });
}

export async function dismissNotice(userId: string, id: string): Promise<AutomationRow> {
  await change(userId, id, undefined, async (tx, { notice }) => {
    if (notice) await tx.automation.update({ where: { id }, data: { notice: null } });
  });
  return getAutomation(userId, id);
}

/** Only while it is on and posting is not paused. The publisher starts it within a minute. */
export async function runAutomationNow(
  userId: string,
  id: string,
  posts: number
): Promise<RunNowResult> {
  await assertNotPaused(userId);
  return change(userId, id, undefined, async (tx, automation) => {
    if (!automation.enabled) throw new AppError(409, 'Turn this automation on first.');
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.deviantArtAuthState !== 'active') {
      throw new AppError(409, 'Reconnect DeviantArt first. Nothing can be posted without it.');
    }
    if (automation.runNowLogId) {
      throw new AppError(409, 'It is about to run already. You can see it in History.');
    }
    const log = await tx.automationExecutionLog.create({
      data: {
        automationId: id,
        plannedFor: new Date(),
        requestedCount: posts,
        outcome: 'working',
        isManual: true,
      },
    });
    await tx.automation.update({
      where: { id },
      data: { runNowPosts: posts, runNowLogId: log.id },
    });
    return { runId: log.id };
  });
}

/** What will happen with these settings, before they are saved. They need no name yet. */
export async function previewSettings(
  userId: string,
  { id, ...input }: PreviewInput
): Promise<AutomationPreview> {
  const saved = id === undefined ? undefined : await getSettings(userId, id);
  const wanted = { ...clean(input), name: input.name.trim() || 'New automation' };
  assertValid(wanted, saved);
  const preview = await previewAutomation(userId, { ...wanted, id });
  return { sentence: automationSentence(wanted), ...preview };
}

/** Names of tiers used in automations and past jobs, each once whatever its case. */
export async function listTiers(userId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT DISTINCT ON (lower("name")) "name"
    FROM (
      SELECT "subscription_tier_name" AS "name" FROM "automations" WHERE "user_id" = ${userId}
      UNION ALL
      SELECT unnest("subscription_target_tier_names") FROM "automations" WHERE "user_id" = ${userId}
      UNION ALL
      SELECT "target_tier_name" FROM "subscription_queue" WHERE "user_id" = ${userId}
      UNION ALL
      SELECT unnest("target_tier_names") FROM "subscription_queue" WHERE "user_id" = ${userId}
    ) used
    WHERE btrim(coalesce("name", '')) <> ''
    ORDER BY lower("name"), "name"`;
  return rows.map(({ name }) => name);
}
