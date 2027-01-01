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

/** "by you, for subscribers of Tall" */
export function PostBy({ post: { by, audience } }: { post: PostRow }) {
  const who =
    by?.type === 'automation'
      ? `by ${by.name}`
      : by?.type === 'agent'
        ? `by agent ${by.name}`
        : by?.type === 'you'
          ? 'by you'
          : null;
  const readers = audience && `for subscribers of ${audience.tiers.join(', ')}`;
  return <>{[who, readers].filter(Boolean).join(', ') || 'Published'}</>;
}
