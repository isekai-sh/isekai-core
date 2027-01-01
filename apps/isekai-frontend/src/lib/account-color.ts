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

/** Easy to tell apart on a dark page, and none of them means "good", "late" or "failed" there. */
const COLORS = [
  'hsl(208 90% 66%)',
  'hsl(262 85% 76%)',
  'hsl(322 80% 70%)',
  'hsl(18 88% 66%)',
  'hsl(50 85% 60%)',
  'hsl(88 55% 58%)',
  'hsl(184 70% 52%)',
  'hsl(232 30% 78%)',
];

function indexOf(accountId: string): number {
  let hash = 0;
  for (const letter of accountId) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return hash % COLORS.length;
}

/**
 * The colour of an account, which goes with its name and never without it. It comes from the id.
 * If an account that was added earlier has the same one, it is the next that is free, because two
 * accounts of one colour could be mixed up.
 */
export function accountColor(accountId: string, accounts: { id: string }[]): string {
  const taken = new Set<number>();
  for (const id of [...accounts.map((account) => account.id), accountId]) {
    let index = indexOf(id);
    while (taken.size < COLORS.length && taken.has(index)) index = (index + 1) % COLORS.length;
    if (id === accountId) return COLORS[index];
    taken.add(index);
  }
  return COLORS[indexOf(accountId)];
}
