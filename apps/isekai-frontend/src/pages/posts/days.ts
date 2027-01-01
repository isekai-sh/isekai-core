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

import type { PostRow } from '@isekai/shared/api';
import { toInputValues } from '@/lib/timezone';

/** Posts in order, cut into days of the server. */
export function byDay(
  posts: PostRow[],
  timeOf: (post: PostRow) => string | null
): { day: string; posts: PostRow[] }[] {
  const days: { day: string; posts: PostRow[] }[] = [];
  for (const post of posts) {
    const time = timeOf(post);
    const day = time ? toInputValues(new Date(time)).date : '';
    if (days.at(-1)?.day === day) days.at(-1)!.posts.push(post);
    else days.push({ day, posts: [post] });
  }
  return days;
}
