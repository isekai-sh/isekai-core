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

import type { MouseEvent } from 'react';
import { Check, X } from 'lucide-react';
import type { PostRow } from '@isekai/shared/api';
import { useTouchSelect } from '@/hooks/useTouchSelect';
import { cn } from '@/lib/utils';
import { PostPicture } from './PostPicture';
import { useSentence } from './StateText';

interface PostCardProps {
  post: PostRow;
  selected?: boolean;
  /** Review: this one will be rejected */
  marked?: 'reject';
  onOpen(): void;
  onToggle?(event: { shiftKey: boolean }): void;
}

const inSentence = (text: string) => text[0].toLowerCase() + text.slice(1);

/** A post as a tile. Opening it and selecting it are two different things. */
export function PostCard({ post, selected = false, marked, onOpen, onToggle }: PostCardProps) {
  const sentence = useSentence(post);
  const isRejected = marked === 'reject';
  return (
    <article
      className={cn(
        // Tiles far outside the window cost nothing
        'group relative select-none rounded-lg border bg-card [contain-intrinsic-size:auto_240px] [content-visibility:auto] [-webkit-touch-callout:none]',
        selected && 'border-primary ring-2 ring-inset ring-primary'
      )}
    >
      <button
        type="button"
        {...useTouchSelect(onOpen, onToggle)}
        aria-label={`${post.title}, ${isRejected ? 'marked to reject' : inSentence(sentence)}`}
        className="block w-full rounded-lg text-left focus-visible:outline-offset-[-2px]"
      >
        <span className="relative block">
          <PostPicture
            post={post}
            className={cn(
              'w-full rounded-t-[7px] text-base transition-opacity',
              isRejected && 'opacity-30'
            )}
          />
          <span className="absolute bottom-1.5 right-1.5 flex gap-1">
            {post.files > 1 && <Tag>{post.files} images</Tag>}
            {post.isMature && <Tag>Mature</Tag>}
          </span>
          {isRejected && (
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-sm font-medium text-danger">
              <X className="h-8 w-8" />
              Reject
            </span>
          )}
        </span>
        <span className="block truncate px-2 py-1.5 text-second">{post.title}</span>
      </button>
      {onToggle && (
        <SelectBox title={post.title} selected={selected} onToggle={onToggle} isOnPicture />
      )}
    </article>
  );
}

const Tag = ({ children }: { children: React.ReactNode }) => (
  <span className="rounded bg-background/85 px-1.5 py-0.5 text-xs">{children}</span>
);

/** The checkbox of a tile or a row: 24 px to see, 44 px to hit. Shift+click selects a range. */
export function SelectBox({
  title,
  selected,
  onToggle,
  isOnPicture = false,
}: {
  title: string;
  selected: boolean;
  onToggle(event: { shiftKey: boolean }): void;
  isOnPicture?: boolean;
}) {
  return (
    <label className="absolute left-0 top-0 flex h-11 w-11 cursor-pointer items-center justify-center">
      <input
        type="checkbox"
        aria-label={`Select ${title}`}
        checked={selected}
        onChange={() => {}}
        onClick={(event: MouseEvent<HTMLInputElement>) => onToggle({ shiftKey: event.shiftKey })}
        className={cn(
          'peer h-6 w-6 cursor-pointer appearance-none rounded-md border-2 transition-colors checked:border-primary checked:bg-primary',
          isOnPicture ? 'border-foreground/80 bg-background/60' : 'border-input bg-transparent'
        )}
      />
      <Check
        aria-hidden="true"
        className="pointer-events-none absolute hidden h-4 w-4 stroke-[3] text-primary-foreground peer-checked:block"
      />
    </label>
  );
}
