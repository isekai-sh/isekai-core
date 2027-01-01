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

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { BatchResult, KeepResult, KeptBefore, PostRow, RefusedPost } from '@isekai/shared/api';
import { posts } from '@/lib/api/posts';
import { refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { belongs, type QueueKind } from './waiting-images';
import {
  arrived,
  asGrid,
  bringBack,
  EMPTY_SET,
  fill,
  lookAgain,
  restoreSet,
  SET_SIZE,
  showArrived,
  skip,
  waiting,
  type ReviewSet,
} from './review-set';
import { useWaitingImages } from './useWaitingImages';

/** A second press within this time was meant for the images before. */
const SET_GUARD_MS = 700;
const IMAGE_GUARD_MS = 250;
/** New images move to the front by themselves after this time without any input. */
export const IDLE_MS = 5_000;
const MAX_UNDO = 50;

interface Decision {
  /** Empty until the server has answered, and if nothing was changed */
  text: string;
  kept: KeptBefore[];
  rejected: string[];
  before: ReviewSet;
}

const nothing = { posts: [], refused: [] };

/** An answer for every image, also if the request failed. */
async function attempt<R extends BatchResult>(
  ids: string[],
  send: (ids: string[]) => Promise<R>
): Promise<BatchResult & Partial<R>> {
  if (ids.length === 0) return nothing as BatchResult & Partial<R>;
  try {
    return await send(ids);
  } catch (error) {
    const reason = errorText(error);
    return {
      posts: [],
      refused: ids.map((id) => ({ id, title: null, reason })),
    } as unknown as BatchResult & Partial<R>;
  }
}

const images = (count: number) => (count === 1 ? '1 image' : `${count} images`);

/**
 * Judging images: which ones are on the screen, and the decisions. Not with usePostActions,
 * because a whole set is kept and rejected as one decision with one Undo, and because the next
 * images are shown before the server has answered.
 */
export function useReview(kind: QueueKind, tags: string[], view: 'grid' | 'one') {
  const client = useQueryClient();
  const [set, setSet] = useState<ReviewSet>(EMPTY_SET);
  const current = useRef(set);
  const queue = useWaitingImages(kind, () => current.current.ids);
  const { queue: loaded, now, loadMore, isLoadingMore, loadMoreError } = queue;

  const sending = useRef({ count: 0, last: Promise.resolve() });
  const [message, setMessage] = useState('');
  const [refused, setRefused] = useState<RefusedPost[]>([]);
  const undoable = useRef<Decision[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const shownAt = useRef({ set: 0, focus: 0 });

  /** The only way the set changes, so that it is always filled up from the queue. */
  const change = useCallback(
    (next: (set: ReviewSet, rows: PostRow[]) => ReviewSet) => {
      const rows = now()?.rows;
      if (!rows) return;
      const before = current.current;
      const after = fill(kind, next(before, rows), rows);
      if (after === before) return;
      const known = new Set(before.ids);
      if (after.ids.some((id) => !known.has(id))) shownAt.current.set = Date.now();
      // Whoever moves or marks is looking at this set
      else if (after.marked !== before.marked || after.isTouched) shownAt.current.set = 0;
      if (after.focus !== before.focus) shownAt.current.focus = Date.now();
      current.current = after;
      setSet(after);
    },
    // `now` only reads the cache
    [kind]
  );

  // Before anything is painted
  useLayoutEffect(() => change((before) => before), [change, loaded]);
  useLayoutEffect(() => {
    if (view === 'grid') change(asGrid);
  }, [change, view]);

  const rows = loaded?.rows ?? [];
  const ahead = waiting(set, rows);
  const fresh = arrived(kind, set, rows);

  // The next set is there before it is needed
  const needsMore = Boolean(loaded?.next) && ahead.length < SET_SIZE;
  useEffect(() => {
    if (needsMore && !isLoadingMore && !loadMoreError) void loadMore();
  }, [needsMore, isLoadingMore, loadMoreError]);

  /**
   * Requests go out one after another. Judging does not wait for them: the next images are on the
   * screen already, and a key that did nothing would keep an image that was meant to be rejected.
   */
  function inTurn(work: () => Promise<void>): Promise<void> {
    const line = sending.current;
    line.count++;
    line.last = line.last.then(work).finally(() => {
      line.count--;
      if (line.count === 0) void refreshPosts(client);
    });
    return line.last;
  }

  const remember = (decision: Decision) => {
    undoable.current = [...undoable.current, decision].slice(-MAX_UNDO);
    setCanUndo(true);
  };
  const forget = (decision: Decision) => {
    undoable.current = undoable.current.filter((one) => one !== decision);
    setCanUndo(undoable.current.length > 0);
  };

  async function decide(keep: string[], reject: string[]): Promise<void> {
    if (keep.length + reject.length === 0) return;
    const before = current.current;
    const decision: Decision = { text: '', kept: [], rejected: [], before };
    remember(decision);
    setRefused([]);
    const taken = queue.take([...keep, ...reject]);
    change((next) => next);
    const addTags = tags.length > 0 ? { addTags: tags } : {};
    await inTurn(async () => {
      const [kept, rejected] = await Promise.all([
        attempt<KeepResult>(keep, (ids) => posts.keep({ ids, ...addTags })),
        attempt(reject, posts.reject),
      ]);
      const stayed = [...kept.refused, ...rejected.refused];
      const back = taken.filter(({ id }) => stayed.some((one) => one.id === id));
      queue.confirm(
        taken.map(({ id }) => id),
        back
      );
      if (back.length > 0) {
        const ids = back.map(({ id }) => id);
        change((next) => ({
          ...bringBack(next, ids),
          marked: new Set([...next.marked, ...ids.filter((id) => before.marked.has(id))]),
        }));
      }
      setRefused(
        stayed.map((one) => ({
          ...one,
          title: one.title ?? taken.find(({ id }) => id === one.id)?.title ?? null,
        }))
      );

      const text = [
        kept.posts.length > 0 &&
          `${kept.posts.length} kept${tags.length > 0 ? ` with ${tags.join(', ')}` : ''}`,
        rejected.posts.length > 0 && `${rejected.posts.length} rejected`,
      ]
        .filter(Boolean)
        .join(', ');
      setMessage(text || 'Nothing was changed');
      decision.text = text;
      decision.kept = kept.before ?? [];
      decision.rejected = rejected.posts.map(({ id }) => id);
      if (!text) forget(decision);
    });
  }

  async function undo(): Promise<void> {
    const last = undoable.current.at(-1);
    if (!last) return;
    // At once, so that pressing it twice takes back two
    forget(last);
    await inTurn(async () => {
      // All of it was refused, so the images are back already
      if (!last.text) return;
      setRefused([]);
      const [kept, rejected] = await Promise.all([
        attempt(
          last.kept.map(({ id }) => id),
          () => posts.undoKeep({ items: last.kept })
        ),
        attempt(last.rejected, posts.restore),
      ]);
      const back = [...kept.posts, ...rejected.posts];
      const stayed = [...kept.refused, ...rejected.refused];
      const isSkip = last.kept.length + last.rejected.length === 0;
      setRefused(stayed);
      if (back.length === 0 && !isSkip) {
        setMessage('Undo did not work');
        remember(last);
        return;
      }
      queue.confirm(
        [],
        back.filter((post) => belongs(kind, post))
      );
      change((next) => restoreSet(next, last.before));
      setMessage(`Undone: ${last.text}`);
    });
  }

  const isTooSoon = (what: 'set' | 'focus') =>
    Date.now() - shownAt.current[what] < (what === 'set' ? SET_GUARD_MS : IMAGE_GUARD_MS);

  const isJudging = (id: string) => current.current.ids.includes(id);

  return {
    ...queue,
    set,
    ids: set.ids,
    rows,
    /** The images on the screen */
    shown: set.ids.flatMap((id) => rows.find((row) => row.id === id) ?? []),
    /** The one that the keys act on */
    focused: rows.find(({ id }) => id === set.focus) ?? null,
    ahead,
    fresh,
    change,
    message,
    refused,
    clearRefused: () => setRefused([]),

    /** Keeps what is not marked and rejects the rest. */
    settle: () => {
      const { ids, marked } = current.current;
      if (isTooSoon('set')) return Promise.resolve();
      return decide(
        ids.filter((id) => !marked.has(id)),
        ids.filter((id) => marked.has(id))
      );
    },
    keep: (id: string) =>
      isJudging(id) && !isTooSoon('focus') ? decide([id], []) : Promise.resolve(),
    reject: (id: string) =>
      isJudging(id) && !isTooSoon('focus') ? decide([], [id]) : Promise.resolve(),
    /** Leaves them in the queue, for after this pass. */
    skip: (ids: string[]) => {
      if (ids.length === 0) return;
      if (isTooSoon(ids.length > 1 ? 'set' : 'focus')) return;
      const text = `${images(ids.length)} skipped`;
      remember({ text, kept: [], rejected: [], before: current.current });
      setRefused([]);
      setMessage(text);
      change((before) => skip(before, ids));
    },
    lookAgain: () => change(lookAgain),
    showNew: (isPinned: boolean) =>
      change((before, all) => showArrived(kind, before, all, isPinned)),
    undo,
    canUndo,
  };
}

export type Review = ReturnType<typeof useReview>;
