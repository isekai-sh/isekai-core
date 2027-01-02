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

import { dayAndTime } from '@isekai/shared/post-text';
import { useNow } from '@/hooks/useNow';
import { formatServerDateTime, serverTimeZone, toInputValues } from '@/lib/timezone';

interface TimeTextProps {
  at: string;
  /** `day`: Today 19:30. `clock`: 19:30. `full`: Fri 1 Jan, 19:30 GMT+7. */
  form?: 'day' | 'clock' | 'full';
  /** Minutes */
  lateByUpTo?: number;
  /** Adds "in 2 h" on a second line */
  relative?: boolean;
  /** In the middle of a sentence: "today 19:30" */
  isInText?: boolean;
}

/** "in 2 h", "3 min ago", "now" */
export function distanceText(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes === 0) return 'now';
  const text =
    minutes < 60
      ? `${minutes} min`
      : minutes < 48 * 60
        ? `${Math.round(minutes / 60)} h`
        : `${Math.round(minutes / (24 * 60))} days`;
  return ms >= 0 ? `in ${text}` : `${text} ago`;
}

/** A moment in server time. The only way pages show times. */
export function TimeText({
  at,
  form = 'day',
  lateByUpTo = 0,
  relative = false,
  isInText = false,
}: TimeTextProps) {
  const now = useNow();
  const date = new Date(at);
  const clock = (value: Date) => toInputValues(value).time;
  const text =
    form === 'full'
      ? formatServerDateTime(date)
      : form === 'clock'
        ? clock(date)
        : dayAndTime(date, serverTimeZone(), now, isInText);
  const latest = new Date(date.getTime() + lateByUpTo * 60_000);

  return (
    <time dateTime={at} title={formatServerDateTime(date)} className="tabular-nums">
      {lateByUpTo === 0
        ? text
        : form === 'full'
          ? `${text}, up to ${lateByUpTo} minutes later`
          : `${text}-${clock(latest)}`}
      {relative && (
        <span className="block text-second text-muted-foreground">
          {distanceText(date.getTime() - now.getTime())}
        </span>
      )}
    </time>
  );
}
