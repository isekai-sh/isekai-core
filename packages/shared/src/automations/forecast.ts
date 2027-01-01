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

import type { Automation, AutomationScheduleRule, Prisma } from '@prisma/client';
import { planRun, postsPerRun, runAfter } from '../schedule.js';
import { savedNextRun, startRule } from './next-runs.js';
import { planDue, skipReason, type SkipReason } from './runs.js';
import {
  AUTOMATION_ORDER,
  candidates,
  imageSources,
  RULE_ORDER,
  targetTiers,
  type Candidate,
  type Taker,
} from './select-images.js';

/**
 * What the automations of an account will do: their coming times, played forward in order, each
 * taking its images from what the ones before it left. The images and their order come from
 * `candidates`, which the publisher claims from, and the times from `runAfter`, which it plans
 * with.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** How far ahead the end of the images is looked for. */
export const FORECAST_DAYS = 60;

export type ForecastAutomation = Automation & { scheduleRules: AutomationScheduleRule[] };

export interface ForecastRun {
  automation: ForecastAutomation;
  ruleId: string;
  at: Date;
  wanted: number;
  /** How many of them there will be */
  available: number;
  /** Ids in order. Empty for a random choice and for a run that is skipped */
  likely: string[];
  /** It will not run: the account is paused or has to be connected again */
  skipped: SkipReason | null;
}

export interface Forecast {
  runs: ForecastRun[];
  /** Null: no automation is on, or nobody knows when posting goes on */
  lasts: { left: number; perDay: number; until: Date | null } | null;
  /** The automations that were played, in their order */
  automations: ForecastAutomation[];
}

export interface ForecastOptions {
  now: Date;
  /** No runs after this. The end of the images is still looked for, up to FORECAST_DAYS. */
  to: Date;
  timeZone: string;
  /** Plays this one as it is here, instead of as it is saved */
  unsaved?: ForecastAutomation;
  /** Stop as soon as there are enough */
  isEnough?: (runs: ForecastRun[], automations: ForecastAutomation[]) => boolean;
  /** Leave `lasts` out, which is much faster */
  withoutLasts?: boolean;
}

interface PlannedRule {
  automation: ForecastAutomation;
  rule: AutomationScheduleRule;
  next: Date | null;
}

/** When each rule runs next, in the order in which they run in the same minute. */
async function plannedRules(
  db: Prisma.TransactionClient,
  automations: ForecastAutomation[],
  { now, timeZone }: ForecastOptions
): Promise<PlannedRule[]> {
  const planned: PlannedRule[] = [];
  for (const automation of automations) {
    const rules: AutomationScheduleRule[] = [];
    for (const rule of automation.scheduleRules.filter(({ enabled }) => enabled)) {
      // The publisher needs up to a minute to plan a rule that has no time yet
      const nextRunAt =
        savedNextRun(rule, timeZone) ?? (await startRule(db, rule, now, timeZone)).nextRunAt;
      rules.push({ ...rule, nextRunAt });
    }
    // Times that have passed: the next scan of the publisher is about to deal with them
    const overdue = rules.filter(({ nextRunAt }) => nextRunAt && nextRunAt <= now);
    const { due } = planDue(overdue, now, timeZone);
    for (const rule of rules) {
      let next = rule.nextRunAt;
      if (overdue.includes(rule)) {
        const run = due.find((candidate) => candidate.rule === rule);
        next = run ? run.slot : planRun(rule, next!, now, timeZone).next;
      }
      planned.push({ automation, rule, next });
    }
  }
  return planned;
}

/** Calls `visit` for every coming time in order, until it returns false. */
function play(
  planned: PlannedRule[],
  end: Date,
  timeZone: string,
  visit: (planned: PlannedRule, at: Date) => boolean
): void {
  const queue = planned.map((entry) => ({ ...entry }));
  for (;;) {
    let first: PlannedRule | null = null;
    for (const entry of queue) {
      if (entry.next && (!first || entry.next < first.next!)) first = entry;
    }
    if (!first || first.next! > end || !visit(first, first.next!)) return;
    first.next = runAfter(first.rule, first.next!, timeZone);
  }
}

/** The coming times of all automations that are on, without looking at images. */
export async function plannedTimes(
  db: Prisma.TransactionClient,
  userId: string,
  range: { now: Date; from: Date; to: Date; timeZone: string },
  limit = 5000
): Promise<Date[]> {
  const times: Date[] = [];
  const planned = await plannedRules(db, await loadAutomations(db, userId), range);
  play(planned, range.to, range.timeZone, (_, at) => {
    if (at >= range.from) times.push(at);
    return times.length < limit;
  });
  return times;
}

async function loadAutomations(
  db: Prisma.TransactionClient,
  userId: string,
  unsaved?: ForecastAutomation
): Promise<ForecastAutomation[]> {
  const saved = await db.automation.findMany({
    where: { userId, enabled: true, ...(unsaved ? { id: { not: unsaved.id } } : {}) },
    include: { scheduleRules: { where: { enabled: true }, orderBy: RULE_ORDER } },
    orderBy: AUTOMATION_ORDER,
  });
  if (!unsaved) return saved;
  const isBefore = (a: Automation, b: Automation) =>
    a.sortOrder - b.sortOrder ||
    Number(a.createdAt) - Number(b.createdAt) ||
    (a.id < b.id ? -1 : 1);
  return [...saved, unsaved].sort(isBefore);
}

export async function forecast(
  db: Prisma.TransactionClient,
  userId: string,
  options: ForecastOptions
): Promise<Forecast> {
  const { now, to, timeZone, unsaved, isEnough, withoutLasts } = options;
  const [account, automations] = await Promise.all([
    db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { postingPausedAt: true, postingPausedUntil: true, deviantArtAuthState: true },
    }),
    loadAutomations(db, userId, unsaved),
  ]);
  const planned = await plannedRules(db, automations, options);

  const skipped = skipReason(account);
  const skippedUntil = skipped === 'paused' ? account.postingPausedUntil : null;
  // After a pause it may still have to be connected
  const isOpenEnd = skipped !== null && skippedUntil === null;
  const afterPause = account.deviantArtAuthState === 'active' ? null : 'reconnect';
  const skippedAt = (at: Date): SkipReason | null =>
    skipped && (!skippedUntil || at < skippedUntil) ? skipped : afterPause;

  const stock = await Stock.load(db, automations);
  const runs: ForecastRun[] = [];
  const week = new Date(now.getTime() + 7 * DAY_MS);
  const horizon = new Date(now.getTime() + FORECAST_DAYS * DAY_MS);
  const looksForEnd = !withoutLasts && !isOpenEnd && afterPause === null;
  let postsThisWeek = 0;
  let until: Date | null = null;
  let isDone = false;

  const end = withoutLasts
    ? to
    : new Date(Math.max(Number(to), Number(looksForEnd ? horizon : week)));
  play(planned, end, timeZone, ({ automation, rule }, at) => {
    const wanted = postsPerRun(rule);
    if (at <= week) postsThisWeek += wanted;
    const reason = skippedAt(at);
    const { available, likely } = reason
      ? { available: 0, likely: [] }
      : stock.take(automation, wanted);
    if (!reason && available < wanted && at <= horizon) until ??= at;
    if (at <= to && !isDone) {
      runs.push({ automation, ruleId: rule.id, at, wanted, available, likely, skipped: reason });
      isDone = isEnough?.(runs, automations) ?? false;
    }
    // Go on only for what is still unknown
    const isShown = isDone || at > to;
    const isCounted = withoutLasts || (at > week && (until !== null || !looksForEnd));
    return !(isShown && isCounted);
  });

  const hasLasts = automations.length > 0 && looksForEnd;
  const perDay = Math.round((postsThisWeek / 7) * 10) / 10;
  return { runs, automations, lasts: hasLasts ? { left: stock.total, perDay, until } : null };
}

// ---------------------------------------------------------------------------
// The images that are left
// ---------------------------------------------------------------------------

interface Image extends Candidate {
  /** An image that gets a private copy on the way is another one for subscribers */
  key: string;
}

/** The images of automations that choose alike, in groups that are used up one after another. */
interface Pool {
  groups: { images: Image[]; start: number }[];
  keys: Set<string>;
  left: number;
  isNewestFirst: boolean;
}

/**
 * What is left for each automation while the runs are played.
 *
 * A random run does not name its images. For each of them a guess stands in: an image from the
 * middle that counts as used, but that another run can still name. Then a new guess is made.
 */
class Stock {
  private readonly pools = new Map<string, Pool>();
  private readonly used = new Set<string>();
  private readonly guesses = new Map<string, Pool>();
  total = 0;

  static async load(db: Prisma.TransactionClient, automations: ForecastAutomation[]) {
    const stock = new Stock();
    const ids = new Set<string>();
    for (const automation of automations) {
      const key = poolKey(automation);
      if (!key || stock.pools.has(key)) continue;
      const pool: Pool = {
        groups: imageSources(automation).flatMap(() => [
          { images: [], start: 0 },
          { images: [], start: 0 },
        ]),
        keys: new Set(),
        left: 0,
        isNewestFirst: automation.draftSelectionMethod === 'lifo',
      };
      const sources = imageSources(automation);
      for (const image of await candidates(db, automation)) {
        const entry = { ...image, key: image.id };
        pool.groups[groupOf(sources, image)].images.push(entry);
        pool.keys.add(entry.key);
        ids.add(image.id);
      }
      pool.left = pool.keys.size;
      stock.pools.set(key, pool);
    }
    stock.total = ids.size;
    return stock;
  }

  take(automation: ForecastAutomation, wanted: number): { available: number; likely: string[] } {
    const pool = this.pools.get(poolKey(automation) ?? '');
    if (!pool) return { available: 0, likely: [] };
    const available = Math.min(wanted, pool.left);
    if (automation.draftSelectionMethod === 'random') {
      for (let i = 0; i < available; i++) this.guess(pool);
      return { available, likely: [] };
    }

    const images: Image[] = [];
    for (const group of pool.groups) {
      while (images.length < available && group.start < group.images.length) {
        const image = group.images[group.start++];
        if (!this.used.has(image.key)) images.push(image);
      }
    }
    for (const image of images) this.use(image.key);
    if (automation.kind === 'publishing' && automation.stashOnlyByDefault) {
      for (const image of images) this.addPrivateCopy(image);
    }
    return { available, likely: images.map(({ id }) => id) };
  }

  private use(key: string): void {
    this.used.add(key);
    const guessedFrom = this.guesses.get(key);
    if (guessedFrom) {
      this.guesses.delete(key);
      this.guess(guessedFrom);
    } else {
      this.count(key);
    }
  }

  private count(key: string): void {
    for (const pool of this.pools.values()) if (pool.keys.has(key)) pool.left--;
  }

  private guess(pool: Pool): void {
    for (const { images } of pool.groups) {
      const middle = images.length >> 1;
      for (let step = 0; step < images.length; step++) {
        const { key } = images[(middle + step) % images.length];
        if (this.used.has(key) || this.guesses.has(key)) continue;
        this.guesses.set(key, pool);
        this.count(key);
        return;
      }
    }
  }

  /** An image that an automation only uploads can go to subscribers after that. */
  private addPrivateCopy({ id, isLookedAt, createdAt }: Image): void {
    const copy: Image = { id, key: `${id} private`, source: 'check', isLookedAt, createdAt };
    for (const pool of this.pools.values()) {
      if (pool.groups.length === 2) continue; // For everyone
      const group = pool.groups[isLookedAt ? 2 : 3];
      const isBefore = (a: Image, b: Image) => {
        const order = Number(a.createdAt) - Number(b.createdAt) || (a.id < b.id ? -1 : 1);
        return pool.isNewestFirst ? order > 0 : order < 0;
      };
      let index = group.images.findIndex((image) => isBefore(copy, image));
      if (index < 0) index = group.images.length;
      group.images.splice(index, 0, copy);
      group.start = Math.min(group.start, index);
      pool.keys.add(copy.key);
      pool.left++;
    }
  }
}

function groupOf(sources: string[], { source, isLookedAt }: Candidate): number {
  return sources.indexOf(source) * 2 + (isLookedAt ? 0 : 1);
}

/** The same for automations that take the same images in the same order. Null: it takes none. */
function poolKey(automation: Taker): string | null {
  const { kind, draftSelectionMethod } = automation;
  if (kind === 'publishing') return JSON.stringify([kind, draftSelectionMethod]);
  if (!automation.subscriptionTierName) return null;
  return JSON.stringify([kind, draftSelectionMethod, targetTiers(automation)]);
}
