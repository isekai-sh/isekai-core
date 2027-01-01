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

import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PostRow } from '@isekai/shared/api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { Key } from './Key';
import { LargePicture } from './LargePicture';

interface LookCloserProps {
  post: PostRow;
  isMarked: boolean;
  onMark(): void;
  /** Null at an edge of the set */
  onPrevious: (() => void) | null;
  onNext: (() => void) | null;
  onClose(): void;
}

/** One image of the set over the whole window. It marks, like the grid below it. */
export function LookCloser({
  post,
  isMarked,
  onMark,
  onPrevious,
  onNext,
  onClose,
}: LookCloserProps) {
  const { data: detail } = useQuery({
    queryKey: postKeys.detail(post.id),
    queryFn: () => posts.get(post.id),
    staleTime: 30_000,
  });
  const original = detail?.fileList[0]?.original;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex h-[100dvh] w-screen max-w-none flex-col gap-3 rounded-none p-3 sm:p-4"
        onKeyDown={(event) => {
          if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
            return;
          }
          const isOnButton = (event.target as Element).closest('button, a, video');
          const action = {
            ArrowLeft: onPrevious,
            ArrowRight: onNext,
            x: onMark,
            ' ': isOnButton ? null : onClose,
          }[event.key.length === 1 ? event.key.toLowerCase() : event.key];
          if (!action) return;
          event.preventDefault();
          action();
        }}
        // Not on the first button: Space closes, and would press it
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <div className="pr-8">
          <DialogTitle className="text-base leading-6 [overflow-wrap:anywhere]">
            {post.title}
          </DialogTitle>
          <DialogDescription>
            {post.check && !post.check.passed
              ? `The check found: ${post.check.reasons.join(', ')}`
              : post.tags.join(', ') || 'No tags'}
          </DialogDescription>
        </div>
        <div className="min-h-0 flex-1 [&>div]:h-full">
          <LargePicture
            key={post.id}
            post={post}
            detail={detail}
            className="min-h-0 flex-1 border-0 bg-transparent"
          >
            {isMarked && (
              <span className="absolute left-2 top-2 rounded bg-destructive px-2 py-1 text-sm font-semibold text-destructive-foreground">
                Reject
              </span>
            )}
          </LargePicture>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            variant="outline"
            className="h-11 lg:h-9"
            disabled={!onPrevious}
            onClick={() => onPrevious?.()}
            aria-label="Previous image"
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            className="h-11 min-w-36 lg:h-9"
            aria-pressed={isMarked}
            onClick={onMark}
          >
            {isMarked ? 'Do not reject' : 'Mark to reject'} <Key>X</Key>
          </Button>
          <Button
            variant="outline"
            className="h-11 lg:h-9"
            disabled={!onNext}
            onClick={() => onNext?.()}
            aria-label="Next image"
          >
            <ChevronRight />
          </Button>
          {original && (
            <Button variant="ghost" className="h-11 lg:h-9" asChild>
              <a href={original} target="_blank" rel="noopener noreferrer">
                Original file
              </a>
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
