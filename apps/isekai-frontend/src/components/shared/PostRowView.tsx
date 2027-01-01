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

import type { ReactNode } from 'react';
import type { PostRow } from '@isekai/shared/api';
import { useTouchSelect } from '@/hooks/useTouchSelect';
import { cn } from '@/lib/utils';
import { SelectBox } from './PostCard';
import { PostPicture } from './PostPicture';
import { StateText } from './StateText';

interface PostRowViewProps {
  post: PostRow;
  time?: ReactNode;
  /** Instead of the sentence about its state */
  note?: ReactNode;
  actions?: ReactNode;
  selected?: boolean;
  onOpen(): void;
  onToggle?(event: { shiftKey: boolean }): void;
}

/**
 * A post as a row: picture, title, and what happens with it. The time is in front, or on a narrow
 * screen on its own line above the title, so it can always be seen.
 */
export function PostRowView({
  post,
  time,
  note,
  actions,
  selected = false,
  onOpen,
  onToggle,
}: PostRowViewProps) {
  const hasTime = Boolean(time);
  return (
    <div
      className={cn(
        'relative flex min-h-[72px] items-center gap-2 border-b px-1 transition-colors hover:bg-card',
        onToggle && 'pl-11',
        selected && 'bg-accent hover:bg-accent'
      )}
    >
      {onToggle && (
        <span className="absolute left-0 top-1/2 h-11 w-11 -translate-y-1/2">
          <SelectBox title={post.title} selected={selected} onToggle={onToggle} />
        </span>
      )}
      <button
        type="button"
        {...useTouchSelect(onOpen, onToggle)}
        className={cn(
          'grid min-w-0 flex-1 select-none grid-cols-[56px_minmax(0,1fr)] content-center gap-x-3 py-2 text-left',
          hasTime && 'lg:grid-cols-[7rem_56px_minmax(0,1fr)]'
        )}
      >
        <PostPicture
          post={post}
          className={cn(
            'col-start-1 h-14 w-14 self-center rounded',
            hasTime
              ? 'row-span-3 row-start-1 lg:col-start-2 lg:row-span-2 lg:row-start-1'
              : 'row-span-2 row-start-1'
          )}
        />
        {/* Title first, also for a screen reader: "Moonlit Lantern, goes out today 19:30" */}
        <span
          className={cn(
            'col-start-2 self-end truncate font-medium',
            hasTime && 'row-start-2 lg:col-start-3 lg:row-start-1'
          )}
        >
          {post.title}
        </span>
        <span
          className={cn(
            'col-start-2 text-second text-muted-foreground [overflow-wrap:anywhere]',
            hasTime && 'row-start-3 lg:col-start-3 lg:row-start-2'
          )}
        >
          {note ?? <StateText post={post} />}
        </span>
        {hasTime && (
          <span className="col-start-2 row-start-1 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:self-center">
            {time}
          </span>
        )}
      </button>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
