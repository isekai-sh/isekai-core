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
 * When schedule rules run, and how times are written. No imports, so the frontend uses it too.
 *
 * The timezone is always passed in. Nothing here reads the zone of the machine or the browser.
 */

export const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

export interface ScheduleRule {
  /** fixed_time, fixed_interval or daily_quota */
  type: string;
  timeOfDay?: string | null;
  intervalMinutes?: number | null;
  deviationsPerInterval?: number | null;
  dailyQuota?: number | null;
  /** Weekday names. Empty or missing means every day. */
  daysOfWeek?: unknown;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A daily quota goes out one post at a time, this far apart, from midnight on. */
export const QUOTA_STEP_MINUTES = 5;
/** A run this late is an ordinary delay, also when midnight has passed since. */
const ON_TIME_MS = 10 * MINUTE;

// ---------------------------------------------------------------------------
// Dates in a timezone
// ---------------------------------------------------------------------------

export interface ZonedFields {
  year: number;
  /** 1 to 12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = locale + JSON.stringify(options);
  let found = formatters.get(key);
  if (!found) formatters.set(key, (found = new Intl.DateTimeFormat(locale, options)));
  return found;
}

export function toZoned(date: Date, timeZone: string): ZonedFields {
  const fields: Record<string, number> = {};
  for (const { type, value } of formatter('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(date)) {
    fields[type] = Number(value);
  }
  const { year, month, day, hour, minute } = fields;
  return { year, month, day, hour, minute };
}

const asUtc = ({ year, month, day, hour, minute }: ZonedFields) =>
  Date.UTC(year, month - 1, day, hour, minute);

/**
 * The moment a clock in the zone shows these fields. A day past the end of the month rolls over.
 * A time skipped by a clock change becomes the same time after the change. A time that occurs
 * twice means the first one, so a rule runs once on such a day.
 */
export function fromZoned(fields: ZonedFields, timeZone: string): Date {
  const wanted = asUtc(fields);
  const offsetAt = (time: number) => asUtc(toZoned(new Date(time), timeZone)) - time;
  const before = wanted - offsetAt(wanted - DAY);
  const after = wanted - offsetAt(wanted + DAY);
  const exact = [before, after].filter((time) => time + offsetAt(time) === wanted);
  return new Date(exact.length > 0 ? Math.min(...exact) : before);
}

/** The start of a day in the zone, `days` after the day of `date`. */
export function startOfDay(date: Date, timeZone: string, days = 0): Date {
  const { year, month, day } = toZoned(date, timeZone);
  return fromZoned({ year, month, day: day + days, hour: 0, minute: 0 }, timeZone);
}

/** The same text for the same clock time, whatever the zone. */
function clockKey(date: Date, timeZone: string): string {
  const { year, month, day, hour, minute } = toZoned(date, timeZone);
  return [year, month, day, hour, minute].join('-');
}

const dayKey = (date: Date, timeZone: string) =>
  clockKey(date, timeZone).split('-').slice(0, 3).join('-');

function weekdaysOf(rule: ScheduleRule): readonly string[] {
  return Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.length > 0 ? rule.daysOfWeek : WEEKDAYS;
}

function runsOnDayOf(rule: ScheduleRule, date: Date, timeZone: string): boolean {
  const weekday = WEEKDAYS[new Date(asUtc(toZoned(date, timeZone))).getUTCDay()];
  return weekdaysOf(rule).includes(weekday);
}

// ---------------------------------------------------------------------------
// Runs of a rule
// ---------------------------------------------------------------------------

/** The time of a fixed_time rule on the day of `date` plus `days`, if it runs on that day. */
function fixedTimeOn(rule: ScheduleRule, date: Date, days: number, timeZone: string): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(rule.timeOfDay ?? '');
  if (!match) return null;
  const { year, month, day } = toZoned(date, timeZone);
  const time = { year, month, day: day + days, hour: Number(match[1]), minute: Number(match[2]) };
  const weekday = WEEKDAYS[new Date(asUtc(time)).getUTCDay()];
  return weekdaysOf(rule).includes(weekday) ? fromZoned(time, timeZone) : null;
}

function stepMs(rule: ScheduleRule): number | null {
  if (rule.type === 'daily_quota') return QUOTA_STEP_MINUTES * MINUTE;
  if (rule.type === 'fixed_interval' && rule.intervalMinutes) return rule.intervalMinutes * MINUTE;
  return null;
}

/** `date`, or the start of the next day on which the rule runs. */
function onAllowedDay(rule: ScheduleRule, date: Date, timeZone: string): Date | null {
  if (runsOnDayOf(rule, date, timeZone)) return date;
  for (let days = 1; days <= 7; days++) {
    const start = startOfDay(date, timeZone, days);
    if (runsOnDayOf(rule, start, timeZone)) return start;
  }
  return null;
}

/** The run after a run planned for `date`. Null if the rule has no valid time or interval. */
export function runAfter(rule: ScheduleRule, date: Date, timeZone: string): Date | null {
  if (rule.type === 'fixed_time') {
    for (let days = 0; days <= 8; days++) {
      const time = fixedTimeOn(rule, date, days, timeZone);
      if (time && time > date) return time;
    }
    return null;
  }
  const step = stepMs(rule);
  return step ? onAllowedDay(rule, new Date(date.getTime() + step), timeZone) : null;
}

/** The next start of a day on which the rule runs, for a daily quota that has been reached. */
export function nextDayOf(rule: ScheduleRule, date: Date, timeZone: string): Date | null {
  return onAllowedDay(rule, startOfDay(date, timeZone, 1), timeZone);
}

export interface LastRun {
  /** The planned time of the run if it is known, otherwise when it ran */
  at: Date;
  timeZone: string;
}

/**
 * The next run of a rule without a valid one: it is new, was edited or switched on, or the
 * server's timezone changed. Always in the future, so nothing runs at once or is caught up.
 *
 * A zone further west brings the same clock time round a second time. That time is skipped if the
 * rule has already run for it.
 */
export function firstRun(
  rule: ScheduleRule,
  now: Date,
  timeZone: string,
  last?: LastRun | null
): Date | null {
  if (rule.type === 'fixed_time') {
    const next = runAfter(rule, now, timeZone);
    const isRepeated =
      next && last && clockKey(next, timeZone) === clockKey(last.at, last.timeZone);
    return isRepeated ? runAfter(rule, next, timeZone) : next;
  }

  if (
    rule.type === 'daily_quota' &&
    last &&
    last.timeZone !== timeZone &&
    dayKey(last.at, last.timeZone) === dayKey(now, timeZone)
  ) {
    return nextDayOf(rule, now, timeZone);
  }

  const step = stepMs(rule);
  if (!step) return null;
  const minute = (time: number) => Math.ceil(time / MINUTE) * MINUTE;
  const continued = last ? Math.floor(last.at.getTime() / MINUTE) * MINUTE + step : 0;
  const next = continued > now.getTime() ? continued : minute(now.getTime()) + step;
  return onAllowedDay(rule, new Date(next), timeZone);
}

export interface PlannedRun {
  /** The latest planned time that has passed. Earlier ones were missed and are dropped. */
  slot: Date;
  /** False if it was missed too long ago: on an earlier day, beyond an ordinary delay */
  isDue: boolean;
  next: Date | null;
}

/** What to do at `now` about a rule whose next run was planned for `planned`, in the past. */
export function planRun(
  rule: ScheduleRule,
  planned: Date,
  now: Date,
  timeZone: string
): PlannedRun {
  let slot = planned;
  let next: Date | null;
  const step = stepMs(rule);
  if (step) {
    const steps = Math.floor((now.getTime() - planned.getTime()) / step);
    slot = new Date(planned.getTime() + steps * step);
    next = runAfter(rule, slot, timeZone);
  } else {
    for (let days = 0; days <= 7; days++) {
      const time = fixedTimeOn(rule, now, -days, timeZone);
      if (time && time <= now) {
        if (time > planned) slot = time;
        break;
      }
    }
    next = runAfter(rule, now, timeZone);
  }
  const isRecent =
    now.getTime() - slot.getTime() <= ON_TIME_MS ||
    dayKey(slot, timeZone) === dayKey(now, timeZone);
  return { slot, isDue: isRecent && runsOnDayOf(rule, slot, timeZone), next };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** Names people use that the browser and Node only know as an offset, such as GMT+7. */
const ZONE_NAMES: Record<string, string> = {
  'Asia/Jakarta': 'WIB',
  'Asia/Pontianak': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Ujung_Pandang': 'WITA',
  'Asia/Jayapura': 'WIT',
  'Asia/Singapore': 'SGT',
  'Asia/Kuala_Lumpur': 'MYT',
  'Asia/Manila': 'PHT',
  'Asia/Bangkok': 'ICT',
  'Asia/Ho_Chi_Minh': 'ICT',
  'Asia/Saigon': 'ICT',
  'Asia/Hong_Kong': 'HKT',
  'Asia/Tokyo': 'JST',
  'Asia/Seoul': 'KST',
  'Asia/Kolkata': 'IST',
  'Asia/Calcutta': 'IST',
  'Asia/Karachi': 'PKT',
  'Asia/Dubai': 'GST',
  'Europe/Moscow': 'MSK',
  'Europe/Istanbul': 'TRT',
  'Africa/Lagos': 'WAT',
  'Africa/Nairobi': 'EAT',
  'Africa/Johannesburg': 'SAST',
  'America/Sao_Paulo': 'BRT',
  'America/Argentina/Buenos_Aires': 'ART',
};

function zonePart(date: Date, timeZone: string, locale: string): string {
  const parts = formatter(locale, { timeZone, timeZoneName: 'short' }).formatToParts(date);
  return parts.find((part) => part.type === 'timeZoneName')?.value ?? timeZone;
}

/** What people call the zone at that time: WIB, CET or CEST. Otherwise "Kathmandu time". */
export function zoneName(timeZone: string, date = new Date()): string {
  if (ZONE_NAMES[timeZone]) return ZONE_NAMES[timeZone];
  // Each English locale knows the names of its own part of the world
  for (const locale of ['en-US', 'en-GB', 'en-AU', 'en-NZ']) {
    const name = zonePart(date, timeZone, locale);
    if (!/^(GMT|UTC)[+-]/.test(name)) return name;
  }
  return `${timeZone.split('/').at(-1)!.replaceAll('_', ' ')} time`;
}

const twoDigits = (value: number) => String(value).padStart(2, '0');

/** "18:00 WIB" */
export function formatTime(date: Date, timeZone: string): string {
  const { hour, minute } = toZoned(date, timeZone);
  return `${twoDigits(hour)}:${twoDigits(minute)} ${zoneName(timeZone, date)}`;
}

/** "Fri 1 Jan", with the year if it is not this year */
export function formatDate(date: Date, timeZone: string, now = new Date()): string {
  const { year, day } = toZoned(date, timeZone);
  const name = (options: Intl.DateTimeFormatOptions) =>
    formatter('en-US', { timeZone, ...options }).format(date);
  const text = `${name({ weekday: 'short' })} ${day} ${name({ month: 'short' })}`;
  return year === toZoned(now, timeZone).year ? text : `${text} ${year}`;
}

/** "Fri 1 Jan, 18:00 WIB" */
export function formatDateTime(date: Date, timeZone: string, now = new Date()): string {
  return `${formatDate(date, timeZone, now)}, ${formatTime(date, timeZone)}`;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function describeDays(rule: ScheduleRule, ending = ''): string {
  const allDays: string[] = [...WEEKDAYS.slice(1), 'sunday'];
  const days = allDays.filter((day) => weekdaysOf(rule).includes(day));
  if (days.length === 7) return `day${ending}`;
  if (days.join() === WEEKDAYS.slice(1, 6).join()) return `weekday${ending}`;
  const names = days.map((day) => day[0].toUpperCase() + day.slice(1) + ending);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
}

function describeInterval(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'day' : plural(minutes / 1440, 'day');
  if (minutes % 60 === 0) return minutes === 60 ? 'hour' : plural(minutes / 60, 'hour');
  return plural(minutes, 'minute');
}

/** When a rule runs: "Every Friday at 11:00 WIB" */
export function describeSchedule(rule: ScheduleRule, timeZone: string, now = new Date()): string {
  const zone = zoneName(timeZone, now);
  const days = describeDays(rule);
  if (rule.type === 'fixed_time') {
    return `Every ${days} at ${(rule.timeOfDay ?? '?').padStart(5, '0')} ${zone}`;
  }
  if (rule.type === 'fixed_interval') {
    const text = `Every ${describeInterval(rule.intervalMinutes ?? 0)}`;
    return days === 'day' ? text : `${text}, only on ${describeDays(rule, 's')} (${zone})`;
  }
  return `Every ${days} from 00:00 ${zone}, ${QUOTA_STEP_MINUTES} minutes apart`;
}

/** How many posts one run takes. A daily quota takes them one by one. */
export function postsPerRun(rule: ScheduleRule): number {
  return rule.type === 'daily_quota' ? 1 : rule.deviationsPerInterval || 1;
}

export interface DescribedAutomation {
  kind?: string | null;
  stashOnlyByDefault?: boolean | null;
  subscriptionDryRun?: boolean | null;
  subscriptionTierName?: string | null;
}

/** What an automation does with that many drafts: "5 posts", "1 draft to Sta.sh" */
export function describePosts(automation: DescribedAutomation, count: number): string {
  if (automation.kind === 'subscription') {
    const tier = automation.subscriptionTierName ?? 'subscriber';
    return automation.subscriptionDryRun === false
      ? `${plural(count, 'post')} for the ${tier} tier`
      : `${plural(count, 'draft')} checked for the ${tier} tier (dry run)`;
  }
  return automation.stashOnlyByDefault
    ? `${plural(count, 'draft')} to Sta.sh`
    : plural(count, 'post');
}

/** One sentence for one rule: "Every Friday at 11:00 WIB: 5 posts" */
export function describeRule(
  rule: ScheduleRule,
  automation: DescribedAutomation,
  timeZone: string,
  now = new Date()
): string {
  const count = rule.type === 'daily_quota' ? (rule.dailyQuota ?? 0) : postsPerRun(rule);
  return `${describeSchedule(rule, timeZone, now)}: ${describePosts(automation, count)}`;
}
