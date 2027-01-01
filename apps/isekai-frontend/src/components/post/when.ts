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
import { serverTimeZone } from '@/lib/timezone';

/** "today 19:30", inside a sentence */
export const whenText = (at: string, now: Date): string =>
  dayAndTime(new Date(at), serverTimeZone(), now).replace(/^(Today|Tomorrow|Yesterday)/, (word) =>
    word.toLowerCase()
  );
