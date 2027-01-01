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
 * Times for agents. Everything goes out in server time with its UTC offset, and a time without an
 * offset is refused, not guessed.
 */

import { savedNextRun } from '@isekai/shared';
import { z } from 'zod4';

/** The one timezone of this instance, which the `TZ` variable sets. */
export function serverTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** For example 2027-01-31T18:00:00+07:00. Undefined for no date, which leaves the field out. */
export function formatTime(date: Date | null | undefined): string | undefined {
  if (!date) return undefined;
  const offset = -date.getTimezoneOffset();
  const local = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const part = (minutes: number) => String(Math.floor(minutes)).padStart(2, '0');
  const distance = Math.abs(offset);
  return `${local}${offset < 0 ? '-' : '+'}${part(distance / 60)}:${part(distance % 60)}`;
}

/** An argument that is a time. */
export const timeInput = z.iso
  .datetime({
    offset: true,
    error: 'needs a date and time with a UTC offset, such as 2027-01-31T18:00:00+07:00',
  })
  .transform((text) => new Date(text));

/** What an agent plans must be this far ahead, so that a person can still stop it. */
export const AGENT_LEAD_MS = 60 * 60 * 1000;

/** The earliest time that an agent may plan something for. */
export const agentEarliest = () => new Date(Date.now() + AGENT_LEAD_MS);

interface PlannedAutomation {
  enabled: boolean;
  scheduleRules: {
    enabled: boolean;
    nextRunAt: Date | null;
    nextRunTimezone: string | null;
  }[];
}

/** When an automation runs next. Null if it is off, or if the scheduler has not planned it yet. */
export function nextRunOf({ enabled, scheduleRules }: PlannedAutomation): Date | null {
  if (!enabled) return null;
  const timeZone = serverTimezone();
  const times = scheduleRules.flatMap(
    (rule) => (rule.enabled && savedNextRun(rule, timeZone)) || []
  );
  return times.length > 0 ? new Date(Math.min(...times.map(Number))) : null;
}
