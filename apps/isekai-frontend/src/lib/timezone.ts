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

import {
  formatDate,
  formatDateTime,
  formatTime,
  fromZoned,
  toZoned,
  zoneName,
  type ZonedFields,
} from '@isekai/shared/schedule';

/**
 * Times in the app are shown and entered in the server's timezone, never in the browser's.
 * App loads it with the public config before it shows a page (see stores/server-time.ts).
 */
let timeZone = 'UTC';

export function setServerTimeZone(value: string): void {
  timeZone = value;
}

export function serverTimeZone(): string {
  return timeZone;
}

/** "GMT+7" */
export function serverZoneName(): string {
  return zoneName(timeZone);
}

/** "Fri 1 Jan, 18:00 GMT+7" */
export function formatServerDateTime(date: Date | string): string {
  return formatDateTime(new Date(date), timeZone);
}

/** "Fri 1 Jan" */
export function formatServerDate(date: Date | string): string {
  return formatDate(new Date(date), timeZone);
}

/** "18:00 GMT+7" */
export function formatServerTime(date: Date | string): string {
  return formatTime(new Date(date), timeZone);
}

/** What a clock on the server shows at that time. */
export function toServerClock(date: Date): ZonedFields {
  return toZoned(date, timeZone);
}

export function fromServerClock(fields: ZonedFields): Date {
  return fromZoned(fields, timeZone);
}

/** Server time as the values of a date and a time input. */
export function toInputValues(date: Date): { date: string; time: string } {
  const { year, month, day, hour, minute } = toServerClock(date);
  const pad = (value: number) => String(value).padStart(2, '0');
  return { date: `${year}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}` };
}

/** The values of a date and a time input, entered in server time. */
export function fromInputValues(date: string, time: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return fromServerClock({ year, month, day, hour, minute });
}

/**
 * A time as people type it: "19:30", "1930", "9.05", "9", "7:30 pm". Null if it is none.
 *
 * @returns "HH:mm"
 */
export function parseClock(text: string): string | null {
  const match = /^(\d{1,2})(?:[:.h ]?(\d{2}))?\s*(?:([ap])\.?m\.?)?$/i.exec(text.trim());
  if (!match) return null;
  const minute = Number(match[2] ?? 0);
  let hour = Number(match[1]);
  const half = match[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === 'p' ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
