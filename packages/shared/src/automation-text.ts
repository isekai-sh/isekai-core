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

/**
 * An automation in words: its sentence, and what is wrong with its settings. The form shows the
 * same problems that the server refuses. No imports besides types, so the frontend uses it too.
 */
import type { AutomationInput, ScheduleLine, Weekday } from './api/index.js';

/** What the sentence needs to know. */
export type DescribedAutomation = Pick<
  AutomationInput,
  'schedule' | 'audience' | 'takes' | 'lateByUpTo' | 'privateOnly' | 'savedPriceId'
>;

/** In the order of a week, as people read it. */
export const WEEK: readonly Weekday[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];
const WORKDAYS = WEEK.slice(0, 5).join();

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const ORDER = { oldest: 'Oldest first.', newest: 'Newest first.', random: 'In random order.' };
/** More times than this are counted, not listed. */
const MAX_LISTED_TIMES = 6;

export function listText(items: readonly string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
    : items.join('');
}

const isEveryDay = (days: readonly Weekday[]) => days.length === 0 || days.length === WEEK.length;
const inOrder = (days: readonly Weekday[]) => WEEK.filter((day) => days.includes(day));
const capital = (day: string) => day[0].toUpperCase() + day.slice(1);

/** How many posts a day a schedule asks for, on average over a week. */
export function postsPerDay(schedule: readonly ScheduleLine[]): number {
  return schedule.reduce((sum, { posts, times = [], everyMinutes, days }) => {
    const runs = everyMinutes ? (24 * 60) / everyMinutes : times.length;
    return sum + (posts * runs * (days.length || WEEK.length)) / WEEK.length;
  }, 0);
}

/** "every Friday", "every weekday", "every Monday and Friday" */
function everyDays(days: readonly Weekday[]): string {
  const chosen = inOrder(days);
  return chosen.join() === WORKDAYS ? 'every weekday' : `every ${listText(chosen.map(capital))}`;
}

/** "2 hours", "hour", "90 minutes" */
export function intervalText(minutes: number): string {
  if (minutes % 1440 === 0 && minutes > 1440) return plural(minutes / 1440, 'day');
  if (minutes % 60 === 0) return minutes === 60 ? 'hour' : plural(minutes / 60, 'hour');
  return plural(minutes, 'minute');
}

function timesText(times: readonly string[]): string {
  const sorted = [...times].sort();
  return sorted.length > MAX_LISTED_TIMES
    ? `${sorted.length} times from ${sorted[0]} to ${sorted[sorted.length - 1]}`
    : listText(sorted);
}

/** One line: "3 posts a day, at 10:30, 15:30 and 20:30" */
function lineText({ posts, times = [], everyMinutes, days }: ScheduleLine, what: string, to = '') {
  if (everyMinutes) {
    const only = isEveryDay(days) ? '' : `, only ${everyDays(days)}`;
    return `${plural(posts, what)}${to} every ${intervalText(everyMinutes)}${only}`;
  }
  const count = plural(posts * times.length, what);
  const isSplit = posts > 1 && times.length > 1;
  const at = `${isSplit ? `${posts} each at` : 'at'} ${timesText(times)}`;
  if (isEveryDay(days)) return `${count} a day${to}, ${at}`;
  return `${count}${to} ${everyDays(days)}${isSplit ? ',' : ''} ${at}`;
}

/** Several lines for the same days: "3 posts a day, 1 at 10:30 and 2 at 18:00" */
function sameDaysText(lines: ScheduleLine[], what: string, to: string): string | null {
  const [{ days }] = lines;
  const isSame = (line: ScheduleLine) =>
    line.times?.length && inOrder(line.days).join() === inOrder(days).join();
  if (lines.length < 2 || !lines.every(isSame)) return null;

  const each = lines
    .flatMap(({ posts, times = [] }) => times.map((time) => ({ posts, time })))
    .sort((a, b) => a.time.localeCompare(b.time));
  const total = each.reduce((sum, { posts }) => sum + posts, 0);
  const when = isEveryDay(days) ? ` a day${to}` : `${to} ${everyDays(days)}`;
  const at =
    each.length > MAX_LISTED_TIMES
      ? `at ${timesText(each.map(({ time }) => time))}`
      : listText(each.map(({ posts, time }) => `${posts} at ${time}`));
  return `${plural(total, what)}${when}, ${at}`;
}

/** "3 posts a day, at 10:30, 15:30 and 20:30. Oldest first." */
export function automationSentence({
  schedule,
  audience,
  takes,
  lateByUpTo,
  privateOnly,
  savedPriceId,
}: DescribedAutomation): string {
  const isForSubscribers = audience.type === 'subscribers';
  const readers = isForSubscribers ? `for subscribers of ${listText(audience.tiers)}` : '';
  const what = privateOnly && !isForSubscribers ? 'private upload' : 'post';
  const lines = schedule.filter(({ times, everyMinutes }) => times?.length || everyMinutes);
  if (lines.length === 0) return `No times yet${readers && `, ${readers}`}.`;

  const to = readers && ` ${readers}`;
  const isOne = lines.length === 1;
  const together = sameDaysText(lines, what, to);
  const text = isOne
    ? lineText(lines[0], what, to)
    : (together ?? lines.map((line) => lineText(line, what)).join('; '));
  return [
    `${text}${lateByUpTo ? `, up to ${lateByUpTo} minutes later` : ''}.`,
    readers && !isOne && !together && `All ${readers}.`,
    ORDER[takes],
    savedPriceId && !isForSubscribers && 'Then put up for sale.',
  ]
    .filter(Boolean)
    .join(' ');
}

// ---------------------------------------------------------------------------
// What is wrong
// ---------------------------------------------------------------------------

export const MAX_LINES = 10;
export const MAX_TIMES = 24;
export const MAX_POSTS = 100;
export const MAX_TIERS = 10;
/** DeviantArt takes no more */
export const MAX_TAGS = 30;
const INTERVAL = { min: 15, max: 7 * 24 * 60 };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isNumberFrom = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;
const hasTwice = (items: readonly string[]) =>
  new Set(items.map((item) => item.trim().toLowerCase())).size < items.length;

/** By the rest of the path, such as ".times.1" */
function lineProblems({ posts, times, everyMinutes }: ScheduleLine): Record<string, string> {
  const problems: Record<string, string> = {};
  if (!isNumberFrom(posts, 1, MAX_POSTS)) {
    problems['.posts'] = `Enter a number from 1 to ${MAX_POSTS}`;
  }
  if ((times === undefined) === (everyMinutes === undefined)) {
    problems[''] = 'Choose either times of the day or an interval';
  } else if (everyMinutes !== undefined) {
    if (!isNumberFrom(everyMinutes, INTERVAL.min, INTERVAL.max)) {
      problems['.everyMinutes'] = 'Choose something between 15 minutes and 7 days';
    }
  } else if (times!.length === 0) {
    problems['.times'] = 'Add a time';
  } else if (times!.length > MAX_TIMES) {
    problems['.times'] = `Use at most ${MAX_TIMES} times`;
  }
  times?.forEach((time, index) => {
    if (!TIME.test(time)) problems[`.times.${index}`] = 'Enter a time such as 19:30';
    else if (times.indexOf(time) < index) problems[`.times.${index}`] = `${time} is there twice`;
  });
  return problems;
}

/**
 * What is wrong, by the path of the field, such as "schedule.0.times.1". Empty if it can be saved.
 *
 * @param saved the automation as it is. What older versions allowed can stay as long as it is not
 *   changed.
 */
export function automationProblems(
  input: AutomationInput,
  saved?: AutomationInput
): Record<string, string> {
  const problems: Record<string, string> = {};
  const { name, on, schedule, audience, savedPriceId, privateOnly, fillIn } = input;
  if (!name.trim()) problems.name = 'Enter a name';
  else if (name.trim().length > 100) problems.name = 'Use at most 100 characters';

  // One that is off can wait for its times, as those made by older versions do
  if (schedule.length === 0 && (on || !saved || saved.schedule.length > 0)) {
    problems.schedule = 'Add a time';
  }
  if (schedule.length > Math.max(MAX_LINES, saved?.schedule.length ?? 0)) {
    problems.schedule = `Use at most ${MAX_LINES} sets of times`;
  }
  schedule.forEach((line, index) => {
    if (saved?.schedule.some((other) => same(other, line))) return;
    for (const [field, text] of Object.entries(lineProblems(line))) {
      problems[`schedule.${index}${field}`] = text;
    }
  });

  if (audience.type === 'subscribers') {
    const { tiers } = audience;
    if (tiers.length === 0 || tiers.some((tier) => !tier.trim())) {
      problems['audience.tiers'] = 'Name a tier';
    } else if (tiers.length > MAX_TIERS) {
      problems['audience.tiers'] = `Use at most ${MAX_TIERS} tiers`;
    } else if (hasTwice(tiers)) {
      problems['audience.tiers'] = 'A tier is there twice';
    } else if (tiers.some((tier) => tier.trim().length > 100 || /\p{Cc}/u.test(tier))) {
      problems['audience.tiers'] = 'A tier name has at most 100 letters';
    }
    if (savedPriceId !== null)
      problems.savedPriceId = 'Only posts for everyone can be put up for sale';
  } else if (savedPriceId === '') {
    // Chosen in the form, but not which one
    problems.savedPriceId = 'Choose a saved price';
  } else if (savedPriceId && privateOnly && !(saved?.savedPriceId && saved.privateOnly)) {
    problems.privateOnly = 'What stays private cannot be put up for sale';
  }

  const { description, tags, folderIds, displaySize } = fillIn;
  const check = (field: keyof typeof fillIn, isWrong: boolean, text: string) => {
    if (isWrong && !same(fillIn[field], saved?.fillIn[field])) problems[`fillIn.${field}`] = text;
  };
  if (description) {
    const { length } = description.value.trim();
    check('description', length === 0, 'Write a description, or remove this');
    check('description', length > 10_000, 'Use at most 10,000 characters');
  }
  if (tags) {
    const { value } = tags;
    check('tags', value.length === 0, 'Add a tag, or remove this');
    check('tags', value.length > MAX_TAGS, `DeviantArt allows at most ${MAX_TAGS} tags`);
    check('tags', hasTwice(value), 'A tag is there twice');
    check(
      'tags',
      value.some((tag) => !tag.trim()),
      'A tag is empty'
    );
    check(
      'tags',
      value.some((tag) => tag.length > 100),
      'A tag is too long'
    );
  }
  if (folderIds) {
    check('folderIds', folderIds.value.length === 0, 'Choose a folder, or remove this');
    check('folderIds', folderIds.value.length > 10, 'Use at most 10 folders');
  }
  if (displaySize) check('displaySize', !isNumberFrom(displaySize.value, 0, 8), 'Choose a size');
  return problems;
}
