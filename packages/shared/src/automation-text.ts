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

/** An automation in one sentence. No imports besides types, so the frontend uses it too. */
import type { AutomationInput } from './api/index.js';

/** What the sentence needs to know. */
export type DescribedAutomation = Pick<
  AutomationInput,
  'schedule' | 'audience' | 'takes' | 'lateByUpTo' | 'privateOnly' | 'savedPriceId'
>;

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const ORDER = { oldest: 'Oldest first.', newest: 'Newest first.', random: 'In random order.' };

/**
 * "3 posts a day, at 10:30, 15:30 and 20:30. Oldest first."
 *
 * A plain version. W7 finishes it: weekdays, several lines, sale, private copies, random delay.
 */
export function automationSentence({ schedule, audience, takes }: DescribedAutomation): string {
  const lines = schedule.map(({ posts, times = [], everyMinutes }) =>
    everyMinutes
      ? `${plural(posts, 'post')} every ${plural(everyMinutes, 'minute')}`
      : `${plural(posts * times.length, 'post')} a day, at ${times.join(', ')}`
  );
  const readers =
    audience.type === 'subscribers' ? ` for subscribers of ${audience.tiers.join(', ')}` : '';
  return `${lines.join('; ')}${readers}. ${ORDER[takes]}`;
}
