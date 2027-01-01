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

/** An automation of the database as its settings in the app. Reading only. */

import { createHash } from 'node:crypto';
import type { AutomationInput, ScheduleLine, Weekday } from '@isekai/shared/api';
import { MAX_TIMES, WEEK } from '@isekai/shared/automation-text';
import type { AutomationDefaultValue, AutomationScheduleRule, Prisma } from '../db/index.js';

/** Everything the settings are made of. */
export const withParts = {
  scheduleRules: true,
  defaultValues: true,
} as const satisfies Prisma.AutomationInclude;
export type AutomationRecord = Prisma.AutomationGetPayload<{ include: typeof withParts }>;

/** When a rule runs and how many posts it takes, in the form of the app. */
export interface RuleTime {
  posts: number;
  days: Weekday[];
  /** One of the two */
  time?: string;
  everyMinutes?: number;
}

/** Days in the order of the week. Every day is an empty list. */
export function cleanDays(days: unknown): Weekday[] {
  const chosen = WEEK.filter((day) => Array.isArray(days) && days.includes(day));
  return chosen.length === WEEK.length ? [] : chosen;
}

/** "9:05" of older versions is "09:05". */
export const cleanTime = (time: string) => time.trim().replace(/^(\d):/, '0$1:');

/** Null for a rule that the app does not show: it is switched off, or never runs. */
export function timeOfRule(rule: AutomationScheduleRule): RuleTime | null {
  if (!rule.enabled) return null;
  const common = { posts: rule.deviationsPerInterval || 1, days: cleanDays(rule.daysOfWeek) };
  if (rule.type === 'fixed_time' && rule.timeOfDay) {
    return { ...common, time: cleanTime(rule.timeOfDay) };
  }
  if (rule.type === 'fixed_interval' && rule.intervalMinutes) {
    return { ...common, everyMinutes: rule.intervalMinutes };
  }
  return null;
}

/** Times with the same number of posts and the same days are one line. */
export function linesOf(rules: AutomationScheduleRule[]): ScheduleLine[] {
  const lines: ScheduleLine[] = [];
  // Times made from one daily number have the same age
  const sorted = [...rules].sort(
    (a, b) =>
      a.priority - b.priority ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.timeOfDay ?? '').localeCompare(b.timeOfDay ?? '') ||
      a.id.localeCompare(b.id)
  );
  for (const rule of sorted) {
    const read = timeOfRule(rule);
    if (!read) continue;
    const { time, everyMinutes, ...common } = read;
    if (time === undefined) {
      lines.push({ ...common, everyMinutes });
      continue;
    }
    const line = lines.find(
      ({ posts, days, times }) =>
        posts === common.posts &&
        days.join() === common.days.join() &&
        times &&
        times.length < MAX_TIMES &&
        // Twice at the same time is two lines, and posts twice as many
        !times.includes(time)
    );
    if (line) line.times!.push(time);
    else lines.push({ ...common, times: [time] });
  }
  for (const line of lines) line.times?.sort();
  return lines;
}

const ORDER_NAMES: Record<string, AutomationInput['takes']> = {
  fifo: 'oldest',
  lifo: 'newest',
  random: 'random',
};

const DELAYS = [0, 5, 15, 30, 60] as const;
/** The choice that covers the saved delay. Older versions allowed any number of seconds. */
const delayOf = (seconds: number): AutomationInput['lateByUpTo'] =>
  DELAYS.find((minutes) => minutes * 60 >= seconds) ?? 60;

const isText = (value: unknown) => typeof value === 'string';
const isTexts = (value: unknown) => Array.isArray(value) && value.every(isText);

/** The names of fields in the database, and what a usable value is. */
export const FILL_FIELDS = {
  description: { name: 'description', isValid: isText },
  tags: { name: 'tags', isValid: isTexts },
  folderIds: { name: 'galleryIds', isValid: isTexts },
  matureLevel: {
    name: 'matureLevel',
    isValid: (value: unknown) => value === 'moderate' || value === 'strict',
  },
  displaySize: { name: 'displayResolution', isValid: Number.isInteger },
} as const satisfies Record<
  keyof AutomationInput['fillIn'],
  { name: string; isValid(value: unknown): boolean }
>;
export const ALWAYS_FIELDS = {
  isMature: 'isMature',
  allowComments: 'allowComments',
  allowDownload: 'allowFreeDownload',
  isAiGenerated: 'isAiGenerated',
  noAi: 'noAi',
  watermark: 'addWatermark',
} as const satisfies Record<keyof AutomationInput['always'], string>;

/** A value that the app does not know or cannot read is left out here, and stays as it is. */
function valuesOf(saved: AutomationDefaultValue[]): Pick<AutomationInput, 'fillIn' | 'always'> {
  const byName = new Map(saved.map((value) => [value.fieldName, value]));
  const fillIn: Record<string, unknown> = {};
  const always: Record<string, unknown> = {};
  for (const [field, { name, isValid }] of Object.entries(FILL_FIELDS)) {
    const found = byName.get(name);
    if (found && isValid(found.value)) {
      fillIn[field] = { value: found.value, replace: !found.applyIfEmpty };
    }
  }
  for (const [field, name] of Object.entries(ALWAYS_FIELDS)) {
    const value = byName.get(name)?.value;
    if (typeof value === 'boolean') always[field] = value;
  }
  return { fillIn, always };
}

export function inputOf(automation: AutomationRecord): AutomationInput {
  const { subscriptionTierName: tier, subscriptionTargetTierNames: tiers } = automation;
  return {
    name: automation.name,
    on: automation.enabled,
    schedule: linesOf(automation.scheduleRules),
    audience:
      automation.kind === 'subscription'
        ? { type: 'subscribers', tiers: tiers?.length > 0 ? tiers : tier ? [tier] : [] }
        : { type: 'everyone' },
    takes: ORDER_NAMES[automation.draftSelectionMethod] ?? 'oldest',
    lateByUpTo: delayOf(automation.jitterMaxSeconds),
    privateOnly: automation.stashOnlyByDefault,
    savedPriceId: automation.autoAddToSaleQueue ? automation.saleQueuePresetId : null,
    ...valuesOf(automation.defaultValues),
  };
}

/**
 * Changes when the settings change. Not `updatedAt`: every run touches that, and then a page that
 * is open during a run could not be saved.
 */
export const versionOf = (input: AutomationInput): string =>
  createHash('sha256').update(JSON.stringify(input)).digest('base64url').slice(0, 20);
