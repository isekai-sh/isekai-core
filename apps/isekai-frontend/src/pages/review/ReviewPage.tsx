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

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Undo2 } from 'lucide-react';
import { useAddImages } from '@/components/add/add-images';
import { ErrorState } from '@/components/ErrorState';
import { TagField } from '@/components/fields/TagField';
import { EmptyState } from '@/components/shared/EmptyState';
import { ListSkeleton } from '@/components/shared/ListSkeleton';
import type { MenuItem } from '@/components/shared/MoreMenu';
import { PageHeader, useWindowTitle } from '@/components/shared/PageHeader';
import { RefusedList } from '@/components/shared/RefusedList';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useCounts } from '@/hooks/useCounts';
import { usePostFromUrl } from '@/hooks/usePostFromUrl';
import { cn } from '@/lib/utils';
import { useFullPage } from '@/stores/frame';
import { useAccount } from '@/stores/session';
import { Key } from './Key';
import { KeysWindow } from './KeysWindow';
import { LookCloser } from './LookCloser';
import type { QueueKind } from './waiting-images';
import { pageKey, TILE } from './review-keys';
import { extendMark, focusOn, neighbour, toggleMark } from './review-set';
import { ReviewGrid } from './ReviewGrid';
import { ReviewStage } from './ReviewStage';
import type { ReviewTextHandle } from './ReviewText';
import { IDLE_MS, useReview, type Review } from './useReview';

type View = 'grid' | 'one';

/** Something kept in this browser for this account. */
function useStored<T>(name: string, fallback: T): [T, (value: T) => void] {
  const key = `isekai:${useAccount().id}:${name}`;
  const [value, setValue] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '') as T;
    } catch {
      return fallback;
    }
  });
  const store = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // It then lasts until the page is closed
    }
  };
  return [value, store];
}

/** Tags without spaces around them, and each once. */
const cleanTags = (tags: string[]) => [
  ...new Map(
    tags.map((tag) => tag.trim()).flatMap((tag) => (tag ? [[tag.toLowerCase(), tag]] : []))
  ).values(),
];

export default function ReviewPage() {
  const [params] = useSearchParams();
  const kind: QueueKind = params.get('set') === 'unchecked' ? 'unchecked' : 'review';
  // Another list starts over
  return <ReviewOf key={kind} kind={kind} />;
}

const NO_REASONS: ReadonlyMap<string, string> = new Map();

function ReviewOf({ kind }: { kind: QueueKind }) {
  const [params, setParams] = useSearchParams();
  const [lastView, setLastView] = useStored<View>('review-look', 'one');
  const asked = params.get('view');
  const view: View = asked === 'one' || asked === 'grid' ? asked : lastView;
  const [storedTags, setTags] = useStored<string[]>('tag-what-i-keep', []);
  const tags = useMemo(() => cleanTags(storedTags), [storedTags]);

  const review = useReview(kind, tags);
  const { set, shown, focused, ahead, fresh, queue, change } = review;
  const { data: counts } = useCounts();
  const { openPost } = usePostFromUrl(set.ids);
  const [isLooking, setLooking] = useState(false);
  const [isShowingKeys, setShowingKeys] = useState(false);
  const [isEditing, setEditing] = useState(false);
  const [isTagging, setTagging] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const text = useRef<ReviewTextHandle>(null);

  const showView = (next: View) => {
    setLastView(next);
    setParams(
      (before) => {
        const after = new URLSearchParams(before);
        after.set('view', next);
        return after;
      },
      { replace: true }
    );
  };

  /** What was typed is part of what is approved. A text that cannot be saved keeps the image here. */
  const keepOne = async (id: string) => {
    if (text.current && !(await text.current.save())) return;
    await review.keep(id);
  };
  const rejectOne = async (id: string) => {
    await text.current?.save();
    await review.reject(id);
  };

  // --- Keys
  const byKey = useRef(false);
  const columns = () =>
    (grid.current && getComputedStyle(grid.current).gridTemplateColumns.split(' ').length) || 1;
  const step = (key: string): number | null => {
    if (key === 'ArrowLeft') return -1;
    if (key === 'ArrowRight') return 1;
    return key === 'ArrowUp' ? -columns() : key === 'ArrowDown' ? columns() : null;
  };
  const onKey = (event: KeyboardEvent) => {
    const key = pageKey(event);
    const id = set.focus;
    if (key === null) return;
    const places = view === 'grid' ? step(key) : null;
    const actions: Record<string, (() => void) | undefined> = {
      '?': () => setShowingKeys(true),
      z: () => void review.undo(),
      g: () => showView(view === 'grid' ? 'one' : 'grid'),
      ...(id && {
        a: () => void keepOne(id),
        ...(view === 'grid'
          ? {
              x: () => change((now) => toggleMark(now, id)),
              ' ': () => setLooking(true),
              Enter: () => void review.settle(),
            }
          : {
              // The same directions as a swipe
              ArrowRight: () => void keepOne(id),
              ArrowLeft: () => void rejectOne(id),
              x: () => void rejectOne(id),
              e: () => setEditing(!isEditing),
              ...(isEditing && { Escape: () => setEditing(false) }),
            }),
      }),
    };
    if (places !== null && id) {
      event.preventDefault();
      byKey.current = true;
      change((now) => {
        const next = neighbour(now, places);
        if (!next) return now;
        return event.shiftKey ? extendMark(now, next) : focusOn(now, next);
      });
      return;
    }
    const action = actions[key];
    if (!action) return;
    event.preventDefault();
    byKey.current = true;
    action();
  };
  const latestKey = useRef(onKey);
  latestKey.current = onKey;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => latestKey.current(event);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);
  // The browser's focus follows, for the screen reader and to scroll it into view
  useLayoutEffect(() => {
    if (!byKey.current || view !== 'grid' || !set.focus || isLooking) return;
    [...(grid.current?.querySelectorAll<HTMLElement>(`[${TILE}]`) ?? [])]
      .find((tile) => tile.getAttribute(TILE) === set.focus)
      ?.focus();
  }, [set.focus, view, isLooking]);

  // Other images start at the top, wherever the button was
  const top = useRef<HTMLDivElement>(null);
  const before = useRef<string[]>([]);
  useLayoutEffect(() => {
    const ids = before.current;
    before.current = set.ids;
    const isOther = !set.ids.some((id) => ids.includes(id));
    if (isOther && (top.current?.getBoundingClientRect().top ?? 0) < 0) {
      top.current?.scrollIntoView();
    }
  }, [set.ids]);

  // --- New images move to the front while nobody is doing anything
  const lastInput = useRef(Date.now());
  useEffect(() => {
    const note = () => {
      lastInput.current = Date.now();
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchmove'];
    for (const name of events) window.addEventListener(name, note, { passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, note);
    };
  }, []);
  const canMove = fresh.length > 0 && set.marked.size === 0 && view === 'grid' && !isLooking;
  const { showNew } = review;
  const showNewRef = useRef(showNew);
  showNewRef.current = showNew;
  useEffect(() => {
    if (!canMove) return;
    const timer = setInterval(() => {
      if (Date.now() - lastInput.current < IDLE_MS || document.querySelector('[role="dialog"]')) {
        return;
      }
      showNewRef.current(set.isTouched);
    }, 500);
    return () => clearInterval(timer);
  }, [canMove, set.isTouched]);

  // --- The pictures of the next set are there before it is
  const upcoming = ahead
    .slice(0, 24)
    .flatMap(({ picture }) => picture ?? [])
    .join('\n');
  useEffect(() => {
    if (view !== 'grid' || !upcoming) return;
    for (const picture of upcoming.split('\n')) new Image().src = picture;
  }, [upcoming, view]);

  const reasons = useMemo(
    () => new Map(review.refused.map(({ id, reason }) => [id, reason])),
    [review.refused]
  );
  // An outage has one reason for all of them, which is said once and not on every tile
  const [commonReason] =
    reasons.size > 1 && new Set(reasons.values()).size === 1 ? reasons.values() : [];
  const mark = useCallback(
    (id: string, isRange: boolean) => {
      byKey.current = false;
      change((now) => toggleMark(now, id, isRange));
    },
    [change]
  );
  const look = useCallback(
    (id: string) => {
      change((now) => focusOn(now, id));
      setLooking(true);
    },
    [change]
  );

  const unchecked = counts?.unchecked ?? 0;
  const more: MenuItem[] = [
    { label: 'Trash', to: '/posts/trash' },
    ...(kind === 'unchecked'
      ? [{ label: 'New images to review', to: '/review' }]
      : unchecked > 0
        ? [
            {
              label: `Ready images not looked at yet (${unchecked.toLocaleString('en-US')})`,
              to: '/review?set=unchecked',
            },
          ]
        : []),
    ...(view === 'one' ? [{ label: 'Tag what I approve', onClick: () => setTagging(true) }] : []),
    { label: 'Keys', onClick: () => setShowingKeys(true) },
  ];
  const title = kind === 'review' ? 'Review' : 'Not looked at yet';
  useWindowTitle(title);
  // Also while the first ones load, so that nothing jumps when they are there
  const isStage = view === 'one' && (queue ? shown.length > 0 : !review.error);
  useFullPage(isStage);
  const header = (
    <PageHeader
      title={title}
      count={queue?.total || undefined}
      // Up here it moves no image
      action={
        fresh.length > 0 && (
          <Button
            variant="secondary"
            className="-my-1 h-11 lg:my-0 lg:h-9"
            onClick={() => review.showNew(false)}
          >
            {fresh.length} new, show {fresh.length === 1 ? 'it' : 'them'}
          </Button>
        )
      }
      more={more}
    />
  );

  if (isStage) {
    const undo = review.canUndo ? () => void review.undo() : null;
    return (
      <>
        <ReviewStage
          post={focused}
          next={focused ? [...shown.slice(shown.indexOf(focused) + 1), ...ahead].slice(0, 3) : []}
          title={title}
          total={queue?.total ?? 0}
          fresh={fresh.length}
          onShowNew={() => review.showNew(false)}
          reason={focused ? reasons.get(focused.id) : undefined}
          tags={tags}
          message={review.message}
          notice={
            (review.refused.some(({ id }) => !set.ids.includes(id)) || review.isError) && (
              <>
                <RefusedList
                  refused={review.refused.filter(({ id }) => !set.ids.includes(id))}
                  onClose={review.clearRefused}
                />
                {review.isError && <NotChecked />}
              </>
            )
          }
          more={more}
          onApprove={() => focused && keepOne(focused.id)}
          onReject={() => focused && rejectOne(focused.id)}
          onUndo={undo}
          onGrid={() => showView('grid')}
          isEditing={isEditing}
          onEdit={setEditing}
          textHandle={text}
          onSaved={review.update}
          onOpen={() => focused && openPost(focused.id)}
        />
        {isTagging && (
          <TagWindow tags={storedTags} onTags={setTags} onClose={() => setTagging(false)} />
        )}
        {isShowingKeys && <KeysWindow onClose={() => setShowingKeys(false)} />}
      </>
    );
  }

  if (!queue) {
    return (
      <>
        {header}
        {review.error ? (
          <ErrorState
            title="Images could not be loaded"
            error={review.error}
            onRetry={review.refetch}
            isRetrying={review.isFetching}
          />
        ) : (
          <ListSkeleton kind="grid" count={24} />
        )}
      </>
    );
  }

  const isEmpty = shown.length === 0;
  const shownIds = new Set(set.ids);
  return (
    // Room for the bar at the bottom
    <div ref={top} className={cn('scroll-mt-4', !isEmpty && 'pb-20 lg:pb-0')}>
      {header}
      {kind === 'unchecked' && (
        <p className="-mt-2 mb-3 text-sm text-muted-foreground">
          These are Ready, but nobody has looked at them. Automations use them when the others run
          out. Approve marks them as looked at.
        </p>
      )}
      {!isEmpty && <Controls view={view} onView={showView} tags={storedTags} onTags={setTags} />}
      <RefusedList
        // The tiles that stayed say it themselves
        refused={review.refused.filter(({ id }) => !shownIds.has(id))}
        onClose={review.clearRefused}
      />
      {review.isError && <NotChecked />}
      {commonReason && view === 'grid' && !isEmpty && (
        <p role="alert" className="mb-3 text-sm text-danger">
          {reasons.size} images were not changed: {commonReason}
        </p>
      )}
      {isEmpty ? (
        <>
          <Nothing kind={kind} review={review} />
          <div className="flex items-center justify-center gap-3">
            <p aria-live="polite" className="text-sm text-muted-foreground">
              {review.message}
            </p>
            <UndoButton review={review} isShort={false} />
          </div>
        </>
      ) : (
        <ReviewGrid
          ref={grid}
          shown={shown}
          marked={set.marked}
          focusedId={set.focus}
          reasons={commonReason ? NO_REASONS : reasons}
          onMark={mark}
          onLook={look}
        />
      )}

      {!isEmpty && (
        <ActionBar>
          <SetActions review={review} />
        </ActionBar>
      )}

      {isLooking && focused && view === 'grid' && (
        <LookCloser
          post={focused}
          isMarked={set.marked.has(focused.id)}
          onMark={() => mark(focused.id, false)}
          onPrevious={neighbourAction(-1)}
          onNext={neighbourAction(1)}
          onClose={() => setLooking(false)}
        />
      )}
      {isShowingKeys && <KeysWindow onClose={() => setShowingKeys(false)} />}
    </div>
  );

  function neighbourAction(places: number): (() => void) | null {
    const next = neighbour(set, places);
    return next ? () => change((now) => focusOn(now, next)) : null;
  }
}

const NotChecked = () => (
  <p role="status" className="mb-3 text-sm text-warning">
    New images could not be checked. This is tried again by itself.
  </p>
);

function TagWindow({
  tags,
  onTags,
  onClose,
}: {
  tags: string[];
  onTags(tags: string[]): void;
  onClose(): void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Tag what I approve</DialogTitle>
          <DialogDescription>
            Every image you approve gets these tags, until you remove them here.
          </DialogDescription>
        </DialogHeader>
        <TagField value={tags} onChange={onTags} suggestSaved />
      </DialogContent>
    </Dialog>
  );
}

/** How to look, and what to tag */
function Controls({
  view,
  onView,
  tags,
  onTags,
}: {
  view: View;
  onView(view: View): void;
  tags: string[];
  onTags(tags: string[]): void;
}) {
  const [isTagging, setTagging] = useState(false);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <div role="group" aria-label="View" className="flex rounded-md border border-input p-0.5">
        {(['grid', 'one'] as const).map((one) => (
          <button
            key={one}
            type="button"
            aria-pressed={view === one}
            onClick={() => onView(one)}
            className={cn(
              'h-10 rounded px-3 text-sm font-medium text-muted-foreground lg:h-8',
              view === one && 'bg-secondary text-foreground'
            )}
          >
            {one === 'grid' ? 'Grid' : 'One by one'}
          </button>
        ))}
      </div>
      <Button
        variant="outline"
        className="h-11 font-medium lg:hidden"
        aria-expanded={isTagging}
        onClick={() => setTagging(!isTagging)}
      >
        {tags.length > 0 ? `Tagging: ${tags.length}` : 'Tag what I approve'}
      </Button>
      <div
        className={cn(
          'w-full flex-wrap items-center gap-2 lg:flex lg:w-auto',
          isTagging ? 'flex' : 'hidden'
        )}
      >
        <span className="hidden text-sm text-muted-foreground lg:inline">Tag what I approve:</span>
        <TagField value={tags} onChange={onTags} suggestSaved />
      </div>
    </div>
  );
}

/** Takes back the last decision. Without its word on a phone, where it has little room. */
function UndoButton({
  review,
  isShort = true,
  className,
}: {
  review: Review;
  isShort?: boolean;
  className?: string;
}) {
  if (!review.canUndo) return null;
  return (
    <Button
      variant="outline"
      aria-label="Undo"
      className={cn('h-11 px-3 lg:h-9', className)}
      onClick={() => void review.undo()}
    >
      <Undo2 /> <span className={cn(isShort && 'hidden sm:inline')}>Undo</span> <Key>Z</Key>
    </Button>
  );
}

/** Stays at the bottom of the window, above the menu of the phone and the bar of an upload. */
function ActionBar({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label="Decide"
      data-bottom-bar="page"
      className="fixed inset-x-0 bottom-[calc(4rem+var(--upload-bar,0px))] z-30 flex items-center gap-2 border-t bg-popover p-3 lg:sticky lg:bottom-[calc(1rem+var(--upload-bar,0px))] lg:mt-3 lg:rounded-lg lg:border"
    >
      {children}
    </div>
  );
}

function SetActions({ review }: { review: Review }) {
  const { set } = review;
  const marked = set.marked.size;
  const kept = set.ids.length - marked;
  const label =
    marked === 0
      ? kept === 1
        ? 'Approve it'
        : `Approve all ${kept}`
      : kept === 0
        ? `Reject all ${marked}`
        : `Approve ${kept}, reject ${marked}`;
  return (
    <>
      <div className="mr-auto min-w-0">
        <p
          aria-live="polite"
          className={cn(
            'text-sm text-muted-foreground',
            review.canUndo && 'sr-only sm:not-sr-only'
          )}
        >
          {marked > 0 && review.refused.length === 0 ? (
            `${marked} marked`
          ) : review.message ? (
            review.message
          ) : (
            <>
              <span className="lg:hidden">Tap what to reject</span>
              <span className="hidden lg:inline">
                Click what you do not want, then approve the rest. <Key>X</Key> marks,{' '}
                <Key>Space</Key> looks closer.
              </span>
            </>
          )}
        </p>
      </div>
      <UndoButton review={review} />
      <Button className="h-11 lg:h-9" onClick={() => void review.settle()}>
        {label} <Key>Enter</Key>
      </Button>
    </>
  );
}

function Nothing({ kind, review }: { kind: QueueKind; review: Review }) {
  const { queue, isLoadingMore, loadMoreError, loadMore } = review;
  const open = useAddImages((state) => state.open);
  if (loadMoreError) {
    return (
      <ErrorState
        title="The next images could not be loaded"
        error={loadMoreError}
        onRetry={loadMore}
      />
    );
  }
  if (isLoadingMore || queue?.next) return <ListSkeleton kind="grid" count={24} />;
  if (kind === 'unchecked') {
    return (
      <EmptyState
        title="You have looked at every Ready image."
        action={
          <Button variant="outline" asChild>
            <Link to="/posts/ready">Show Ready</Link>
          </Button>
        }
      />
    );
  }
  return (
    <EmptyState
      title="Nothing to review."
      text="New images from ComfyUI and uploads appear here by themselves."
      action={<Button onClick={() => open()}>Add images</Button>}
    />
  );
}
