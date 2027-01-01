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

import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// The font sizes of tailwind.config.js. Otherwise they count as colours and remove each other.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['title', 'second'] }] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Bento grid card sizes
export type CardSize = 'regular' | 'medium' | 'large';

// Browse view modes
export type ViewMode = 'masonry' | 'bento' | 'grid';

/**
 * Calculate card size based on engagement score
 * Used for bento grid layout to determine which items should be featured
 */
export function calculateCardSize(favourites: number, comments: number): CardSize {
  const score = favourites + comments * 2;
  if (score >= 1000) return 'large';
  if (score >= 300) return 'medium';
  return 'regular';
}
