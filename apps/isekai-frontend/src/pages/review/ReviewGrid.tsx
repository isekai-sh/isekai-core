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

import { forwardRef, memo } from 'react';
import { X, ZoomIn } from 'lucide-react';
import type { PostRow } from '@isekai/shared/api';
import { PostPicture } from '@/components/shared/PostPicture';
import { cn } from '@/lib/utils';
import { TILE } from './review-keys';

interface ReviewGridProps {
  shown: PostRow[];
  marked: ReadonlySet<string>;
  focusedId: string | null;
  /** Why an image stayed, by its id */
  reasons: ReadonlyMap<string, string>;
  onMark(id: string, isRange: boolean): void;
  onLook(id: string): void;
}

/** A set of images. Wide enough for the whole set to be on the screen, so nothing is judged unseen. */
export const ReviewGrid = forwardRef<HTMLDivElement, ReviewGridProps>(function ReviewGrid(
  { shown, marked, focusedId, reasons, onMark, onLook },
  ref
) {
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Images to judge"
      className="mx-auto grid grid-cols-2 gap-2 sm:grid-cols-4 xl:max-w-[max(840px,calc((100dvh-17rem)*1.5))] xl:grid-cols-6"
    >
      {shown.map((post) => (
        <Tile
          key={post.id}
          post={post}
          isMarked={marked.has(post.id)}
          isFocused={post.id === focusedId}
          reason={reasons.get(post.id)}
          onMark={onMark}
          onLook={onLook}
        />
      ))}
    </div>
  );
});

interface TileProps {
  post: PostRow;
  isMarked: boolean;
  isFocused: boolean;
  reason?: string;
  onMark(id: string, isRange: boolean): void;
  onLook(id: string): void;
}

const Tile = memo(function Tile({ post, isMarked, isFocused, reason, onMark, onLook }: TileProps) {
  const warning = post.check && !post.check.passed ? post.check.reasons.join(', ') : null;
  return (
    <div
      className={cn(
        'group relative overflow-hidden rounded-lg border bg-card',
        isMarked && 'border-destructive',
        isFocused && 'lg:outline lg:outline-2 lg:outline-offset-2 lg:outline-foreground'
      )}
    >
      <button
        type="button"
        {...{ [TILE]: post.id }}
        tabIndex={isFocused ? 0 : -1}
        aria-pressed={isMarked}
        aria-label={`Reject ${post.title}`}
        aria-description={warning ?? undefined}
        title={post.title}
        onClick={(event) => onMark(post.id, event.shiftKey)}
        className="block w-full select-none focus-visible:outline-none"
      >
        <PostPicture
          post={post}
          className={cn('w-full transition-opacity duration-100', isMarked && 'opacity-30')}
        />
      </button>
      {isMarked && (
        <span className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-sm font-semibold">
          <X className="h-10 w-10 text-red-400" strokeWidth={3} aria-hidden="true" />
          Reject
        </span>
      )}
      <span className="pointer-events-none absolute bottom-1 left-1 flex max-w-[calc(100%-3rem)] flex-col items-start gap-1 text-xs">
        {post.files > 1 && <Label>{post.files} files</Label>}
        {post.isMature && <Label>Mature</Label>}
        {warning && <Label isWarning>{warning}</Label>}
        {reason && <Label isWarning>{reason}</Label>}
      </span>
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Look closer at ${post.title}`}
        onClick={() => onLook(post.id)}
        className="absolute bottom-0 right-0 flex h-11 w-11 items-center justify-center transition-opacity duration-100 lg:opacity-0 lg:focus-visible:opacity-100 lg:group-hover:opacity-100"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-md bg-background/80">
          <ZoomIn className="h-4 w-4" aria-hidden="true" />
        </span>
      </button>
    </div>
  );
});

function Label({ children, isWarning }: { children: React.ReactNode; isWarning?: boolean }) {
  return (
    <span
      className={cn(
        'line-clamp-2 rounded bg-background/85 px-1.5 py-0.5 text-left',
        isWarning && 'text-amber-300'
      )}
    >
      {children}
    </span>
  );
}
