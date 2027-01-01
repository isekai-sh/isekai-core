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

import { useState } from 'react';
import type { PostRow } from '@isekai/shared/api';
import { cn } from '@/lib/utils';

/** "Moonlit Lantern" is ML */
const initialsOf = (title: string) =>
  title
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0].toUpperCase())
    .join('');

/** The first letters of the title stand in for a missing picture. */
export function PostPicture({
  post,
  className,
}: {
  post: Pick<PostRow, 'title' | 'picture'>;
  className?: string;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  if (post.picture && post.picture !== broken) {
    return (
      <img
        src={post.picture}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setBroken(post.picture)}
        className={cn('aspect-square bg-secondary object-cover', className)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex aspect-square items-center justify-center bg-secondary font-medium text-muted-foreground',
        className
      )}
    >
      {initialsOf(post.title)}
    </span>
  );
}
