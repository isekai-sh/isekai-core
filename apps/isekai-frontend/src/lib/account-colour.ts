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

/** Hues that are easy to tell apart on a dark page, also next to each other */
const HUES = [160, 205, 265, 320, 15, 45, 85, 185];

/** Every account has its own colour, always the same one: the ring of its picture and the line on top. */
export function accountColour(accountId: string): string {
  let sum = 0;
  for (const letter of accountId) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return `hsl(${HUES[sum % HUES.length]} 70% 60%)`;
}
