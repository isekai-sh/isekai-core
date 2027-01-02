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

import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type Ref } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, LayoutGrid, PanelRight, Undo2, X } from 'lucide-react';
import type { PostDetail, PostRow } from '@isekai/shared/api';
import { MoreMenu, type MenuItem } from '@/components/shared/MoreMenu';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { useIsRoomy, useIsWide } from '@/hooks/use-mobile';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import { Key } from './Key';
import { LargePicture } from './LargePicture';
import { ReviewText, type ReviewTextHandle } from './ReviewText';
import { SwipeCard } from './SwipeCard';

/** How much larger a click makes the image, and at least its real size on most screens */
const ZOOM = 2.5;

interface ReviewStageProps {
  /** Null while the first ones load */
  post: PostRow | null;
  /** The next ones, loaded ahead */
  next: PostRow[];
  title: string;
  total: number;
  /** New ones that are not in front yet */
  fresh: number;
  onShowNew(): void;
  /** Why it stayed */
  reason?: string;
  /** What approving adds */
  tags: string[];
  /** For a screen reader */
  message: string;
  notice?: ReactNode;
  more: MenuItem[];
  onApprove(): unknown;
  onReject(): unknown;
  /** Null: nothing to take back */
  onUndo: (() => void) | null;
  onGrid(): void;
  isEditing: boolean;
  onEdit(isEditing: boolean): void;
  textHandle: Ref<ReviewTextHandle>;
  onSaved(post: PostDetail): void;
  /** Opens everything else about it */
  onOpen(): void;
}

const detailOf = (id: string) => ({
  queryKey: postKeys.detail(id),
  queryFn: () => posts.get(id),
  staleTime: 30_000,
});

/** One image with all the room there is, its title, and two answers. The rest waits in a panel. */
export function ReviewStage(props: ReviewStageProps) {
  const { post, next, title, total, fresh, reason, tags, more, isEditing, onEdit } = props;
  const isWide = useIsWide();
  const isRoomy = useIsRoomy();
  /** Everything in one row at the bottom, so that the image has the whole height */
  const isOneRow = isWide && (isRoomy || !isEditing);
  const client = useQueryClient();
  const { data: detail } = useQuery({ ...detailOf(post?.id ?? ''), enabled: post !== null });

  // Not on what was pressed to get here: its ring would be seen with every key
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => stage.current?.focus({ preventScroll: true }), []);

  const upcoming = next.map(({ id }) => id).join();
  useEffect(() => {
    for (const { id, largePicture } of next) {
      if (largePicture) new Image().src = largePicture;
      void client.prefetchQuery(detailOf(id));
    }
  }, [client, upcoming]);

  const text = post && (
    <Details
      key={post.id}
      post={post}
      original={detail?.fileList[0]?.original ?? null}
      textHandle={props.textHandle}
      onSaved={props.onSaved}
      onOpen={props.onOpen}
    />
  );
  const tools = (
    <>
      {props.onUndo && (
        <Button
          variant="ghost"
          className="h-11 gap-2 px-3"
          aria-label="Undo"
          title="Undo (Z)"
          onClick={props.onUndo}
        >
          <Undo2 /> <span className="hidden xl:inline">Undo</span>
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className={cn('h-11 w-11', isEditing && 'bg-accent')}
        aria-label="Details"
        aria-pressed={isEditing}
        title="Title, tags and description (E)"
        disabled={!post}
        onClick={() => onEdit(!isEditing)}
      >
        <PanelRight />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-11 w-11"
        aria-label="Grid"
        title="Many at once (G)"
        onClick={props.onGrid}
      >
        <LayoutGrid />
      </Button>
      <MoreMenu items={more} label={`More for ${title}`} />
    </>
  );
  const count = (
    <>
      <h1 className="whitespace-nowrap text-sm font-medium">
        {title}
        <span className="ml-2 tabular-nums text-muted-foreground">
          {post ? total.toLocaleString('en-US') : ''}
        </span>
      </h1>
      {fresh > 0 && (
        <Button
          variant="secondary"
          size="sm"
          className="rounded-full"
          aria-label={`${fresh} new, show ${fresh === 1 ? 'it' : 'them'}`}
          onClick={props.onShowNew}
        >
          {fresh} new
        </Button>
      )}
    </>
  );

  return (
    <div
      ref={stage}
      tabIndex={-1}
      className="relative isolate flex h-full overflow-hidden outline-none focus-visible:outline-none"
    >
      {/* The light of the image falls on the room around it */}
      {post?.picture && (
        <img
          key={post.picture}
          src={post.picture}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 h-full w-full scale-125 object-cover opacity-20 blur-3xl animate-in fade-in-0 duration-500"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {!isOneRow && (
          <div className="flex h-12 shrink-0 items-center gap-2 pl-4 pr-1">
            {count}
            <div className="ml-auto flex items-center">{tools}</div>
          </div>
        )}
        {props.notice && <div className="shrink-0 px-4 pt-2">{props.notice}</div>}
        <div className="min-h-0 flex-1 lg:pt-3">
          {post ? (
            <SwipeCard
              key={post.id}
              onApprove={props.onApprove}
              onReject={props.onReject}
              behind={
                next[0]?.largePicture && (
                  <img
                    src={next[0].largePicture}
                    alt=""
                    draggable={false}
                    className="h-full w-full object-contain"
                  />
                )
              }
            >
              <Zoom isOn={isWide}>
                {(isZoomed) => (
                  <LargePicture
                    post={post}
                    detail={detail}
                    isZoomed={isZoomed}
                    className="min-h-0 flex-1 rounded-none border-0 bg-transparent"
                  />
                )}
              </Zoom>
            </SwipeCard>
          ) : (
            <div
              role="status"
              aria-label="Loading"
              className="mx-auto h-full w-full max-w-xl animate-pulse rounded-lg bg-secondary/50"
            />
          )}
        </div>
        <div
          data-bottom-bar="page"
          // The title gives way first, so both answers are always there
          className={cn(
            'grid shrink-0 items-center gap-4 px-4 py-3',
            isOneRow &&
              'grid-cols-[minmax(max-content,1fr)_minmax(0,46rem)_minmax(max-content,1fr)]'
          )}
        >
          {isOneRow && <div className="flex items-center gap-3">{count}</div>}
          <div role="toolbar" aria-label="Decide" className="flex items-center gap-4">
            <Button
              variant="outline"
              disabled={!post}
              aria-keyshortcuts="ArrowLeft X"
              className="h-14 w-14 shrink-0 rounded-full touch:h-14 border-2 border-danger/60 bg-background/60 text-danger hover:bg-destructive hover:text-destructive-foreground lg:w-32 xl:w-36 lg:[@media(pointer:fine)]:h-12"
              onClick={() => void props.onReject()}
            >
              <X strokeWidth={2.5} className="!h-6 !w-6 lg:!h-5 lg:!w-5" />
              <span className="sr-only lg:not-sr-only">Reject</span> <Key>←</Key>
            </Button>
            {/* As wide for every title, so the buttons stay where they are */}
            <div className="min-w-0 flex-1 text-center">
              <h2
                title={post?.title}
                className="line-clamp-2 text-base font-semibold leading-snug [overflow-wrap:anywhere] lg:text-lg"
              >
                {post?.title}
              </h2>
              {reason ? (
                <p role="alert" className="line-clamp-2 text-second text-warning">
                  Not changed: {reason}
                </p>
              ) : post?.check && !post.check.passed ? (
                <p
                  title={post.check.reasons.join(', ')}
                  className="line-clamp-2 text-second text-warning"
                >
                  The check found: {post.check.reasons.join(', ')}
                </p>
              ) : (
                tags.length > 0 && (
                  <p className="truncate text-second text-muted-foreground">
                    Approve adds {tags.join(', ')}
                  </p>
                )
              )}
            </div>
            <Button
              disabled={!post}
              aria-keyshortcuts="ArrowRight A"
              className="h-14 w-14 shrink-0 rounded-full touch:h-14 lg:w-32 xl:w-36 lg:[@media(pointer:fine)]:h-12"
              onClick={() => void props.onApprove()}
            >
              <Check strokeWidth={2.5} className="!h-6 !w-6 lg:!h-5 lg:!w-5" />
              <span className="sr-only lg:not-sr-only">Approve</span> <Key>→</Key>
            </Button>
          </div>
          {isOneRow && <div className="flex items-center justify-end">{tools}</div>}
        </div>
        <p aria-live="polite" className="sr-only">
          {props.message}
        </p>
      </div>
      {isEditing &&
        text &&
        (isWide ? (
          <aside
            aria-label="Details"
            className="flex w-80 shrink-0 flex-col overflow-y-auto border-l bg-background/80 p-4"
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base">Details</h2>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close details"
                onClick={() => onEdit(false)}
              >
                <X />
              </Button>
            </div>
            {text}
          </aside>
        ) : (
          <Sheet open onOpenChange={onEdit}>
            <SheetContent side="bottom">
              <SheetTitle>Details</SheetTitle>
              <SheetDescription className="mb-4">Saved by itself.</SheetDescription>
              {text}
            </SheetContent>
          </Sheet>
        ))}
    </div>
  );
}

function Details({
  post,
  original,
  textHandle,
  onSaved,
  onOpen,
}: {
  post: PostRow;
  original: string | null;
  textHandle: Ref<ReviewTextHandle>;
  onSaved(post: PostDetail): void;
  onOpen(): void;
}) {
  return (
    <div>
      <ReviewText post={post} onSaved={onSaved} handle={textHandle} />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={onOpen}>
          Folder and more
        </Button>
        {original && (
          <Button variant="ghost" size="sm" asChild>
            <a href={original} target="_blank" rel="noopener noreferrer">
              Original file
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}

/** A click looks closer, and the mouse then moves the image. A phone zooms with two fingers. */
function Zoom({ isOn, children }: { isOn: boolean; children(isZoomed: boolean): ReactNode }) {
  const [isZoomed, setZoomed] = useState(false);
  const moved = useRef<HTMLDivElement>(null);
  const aim = ({ currentTarget, clientX, clientY }: MouseEvent) => {
    if (!moved.current) return;
    const { left, top, width, height } = currentTarget.getBoundingClientRect();
    const [x, y] = [(clientX - left) / width, (clientY - top) / height];
    moved.current.style.transformOrigin = `${x * 100}% ${y * 100}%`;
  };
  return (
    <div
      className={cn(
        'h-full overflow-hidden',
        isOn && (isZoomed ? 'cursor-zoom-out' : 'cursor-zoom-in')
      )}
      onMouseMove={isZoomed ? aim : undefined}
      onMouseLeave={() => setZoomed(false)}
      onClick={(event) => {
        if (!isOn || (event.target as Element).closest('button, video')) return;
        aim(event);
        setZoomed(!isZoomed);
      }}
    >
      <div
        ref={moved}
        className="h-full transition-transform duration-150 ease-out [&>div]:h-full"
        style={{ transform: isZoomed ? `scale(${ZOOM})` : undefined }}
      >
        {children(isZoomed)}
      </div>
    </div>
  );
}
