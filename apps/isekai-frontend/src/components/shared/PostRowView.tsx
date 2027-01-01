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

/** A post as a row: picture, title, what happens with it, and its time. */
export function PostRowView({
  post,
  time,
  note,
  actions,
  selected = false,
  onOpen,
  onToggle,
}: PostRowViewProps) {
  return (
    <div
      className={cn(
        'relative flex items-center gap-3 border-b py-2',
        onToggle && 'pl-11',
        selected && 'bg-secondary'
      )}
    >
      {onToggle && <SelectBox title={post.title} selected={selected} onToggle={onToggle} />}
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 gap-3 text-left">
        <PostPicture post={post} className="h-14 w-14 shrink-0 rounded" />
        <span className="min-w-0 flex-1 text-sm">
          {time && <span className="block">{time}</span>}
          <span className="block truncate font-medium">{post.title}</span>
          <span className="block text-muted-foreground">{note ?? <StateText post={post} />}</span>
        </span>
      </button>
      {actions && <div className="flex shrink-0 gap-2">{actions}</div>}
    </div>
  );
}
