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

import { postSentence } from '@isekai/shared/post-text';
import type { PostRow } from '@isekai/shared/api';
import { serverTimeZone } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { PostPicture } from './PostPicture';

interface PostCardProps {
  post: PostRow;
  selected?: boolean;
  /** Review: this one will be rejected */
  marked?: 'reject';
  onOpen(): void;
  onToggle?(event: { shiftKey: boolean }): void;
}

/** A post as a tile. Opening it and selecting it are two different things. */
export function PostCard({ post, selected = false, marked, onOpen, onToggle }: PostCardProps) {
  const name = `${post.title}, ${postSentence(post, { timeZone: serverTimeZone() })}`;
  return (
    <article className={cn('relative rounded-lg border', selected && 'ring-2 ring-primary')}>
      <button type="button" onClick={onOpen} aria-label={name} className="block w-full text-left">
        <PostPicture
          post={post}
          className={cn('w-full rounded-t-lg', marked === 'reject' && 'opacity-40')}
        />
        <span className="block truncate p-2 text-sm">{post.title}</span>
      </button>
      {marked === 'reject' && (
        <span className="absolute right-2 top-2 rounded bg-destructive px-2 text-xs">Reject</span>
      )}
      {post.isMature && (
        <span className="absolute bottom-10 right-2 rounded bg-background/80 px-2 text-xs">
          Mature
        </span>
      )}
      {onToggle && <SelectBox title={post.title} selected={selected} onToggle={onToggle} />}
    </article>
  );
}

/** The checkbox of a tile or a row. Shift+click selects everything in between. */
export function SelectBox({
  title,
  selected,
  onToggle,
}: {
  title: string;
  selected: boolean;
  onToggle(event: { shiftKey: boolean }): void;
}) {
  return (
    <label className="absolute left-0 top-0 flex h-11 w-11 items-center justify-center">
      <input
        type="checkbox"
        aria-label={`Select ${title}`}
        checked={selected}
        onChange={() => {}}
        onClick={(event) => onToggle({ shiftKey: event.shiftKey })}
        className="h-6 w-6 accent-primary"
      />
    </label>
  );
}
