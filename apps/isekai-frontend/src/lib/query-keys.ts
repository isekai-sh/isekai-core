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
 * Keys that more than one file uses. The same key must always hold data of the same shape, so a
 * plain query and an infinite query never share one. Invalidate `all` to refresh every shape.
 */
export const galleryFolderKeys = {
  all: ['gallery-folders'],
  /** Gallery page: infinite query of all folders. */
  pages: ['gallery-folders', 'pages'],
  /** Folder picker. */
  picker: ['gallery-folders', 'picker'],
  /** One gallery: to find its name. */
  detail: ['gallery-folders', 'detail'],
} as const;
