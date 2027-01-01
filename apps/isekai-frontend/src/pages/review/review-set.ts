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

import type { PostRow } from '@isekai/shared/api';
import { dateOf, type QueueKind } from './waiting-images';

export const SET_SIZE = 24;

/** What is on the screen. The next images come from the queue when these are decided. */
export interface ReviewSet {
  ids: string[];
  /** To reject when the set is settled */
  marked: ReadonlySet<string>;
  /** Left for later in this pass */
  skipped: ReadonlySet<string>;
  /** Where the keys act */
  focus: string | null;
  /** The person has moved or marked something, so the focused image must stay where it is. */
  isTouched: boolean;
  /** Date of the newest image when this set was chosen. What is newer has arrived since. */
  newest: string;
}

export const EMPTY_SET: ReviewSet = {
  ids: [],
  marked: new Set(),
  skipped: new Set(),
  focus: null,
  isTouched: false,
  newest: '',
};

const isSame = (a: ReviewSet, b: ReviewSet) =>
  a.ids.join() === b.ids.join() &&
  [...a.marked].join() === [...b.marked].join() &&
  a.skipped.size === b.skipped.size &&
  a.focus === b.focus &&
  a.isTouched === b.isTouched &&
  a.newest === b.newest;

/** Images that are neither shown nor skipped. */
export function waiting(set: ReviewSet, rows: PostRow[]): PostRow[] {
  const shown = new Set(set.ids);
  return rows.filter(({ id }) => !shown.has(id) && !set.skipped.has(id));
}

/** Those that arrived while this set was on the screen. */
export const arrived = (kind: QueueKind, set: ReviewSet, rows: PostRow[]): PostRow[] =>
  waiting(set, rows).filter((row) => dateOf(kind, row) > set.newest);

/**
 * Drops what has left the queue and fills up at the end, so nothing on the screen moves but what
 * comes after a decided image. The focus goes to the next image, never to the first.
 */
export function fill(kind: QueueKind, set: ReviewSet, rows: PostRow[]): ReviewSet {
  const listed = new Set(rows.map(({ id }) => id));
  const skipped = new Set([...set.skipped].filter((id) => listed.has(id)));
  const left = set.ids.filter((id) => listed.has(id) && !skipped.has(id));
  const more = waiting({ ...set, ids: left, skipped }, rows).slice(
    0,
    Math.max(0, SET_SIZE - left.length)
  );
  const ids = [...left, ...more.map(({ id }) => id)];

  let focus = set.focus;
  if (!focus || !ids.includes(focus)) {
    const before = set.ids.slice(0, Math.max(0, set.ids.indexOf(focus ?? '')));
    const index = before.filter((id) => left.includes(id)).length;
    focus = ids[Math.min(index, ids.length - 1)] ?? null;
  }
  const next: ReviewSet = {
    ids,
    skipped,
    focus,
    marked: new Set([...set.marked].filter((id) => ids.includes(id))),
    isTouched: left.length > 0 && set.isTouched,
    newest: left.length === 0 && rows[0] ? dateOf(kind, rows[0]) : set.newest,
  };
  return isSame(set, next) ? set : next;
}

export const focusOn = (set: ReviewSet, id: string): ReviewSet => ({
  ...set,
  focus: id,
  isTouched: true,
});

function between({ ids }: ReviewSet, from: string | null, to: string): string[] {
  const [a, b] = [ids.indexOf(from ?? to), ids.indexOf(to)];
  return ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Marks or unmarks one, or with Shift everything from the last one to this one. */
export function toggleMark(set: ReviewSet, id: string, isRange = false): ReviewSet {
  const chosen = isRange ? between(set, set.focus, id) : [id];
  const isOn = !chosen.every((one) => set.marked.has(one));
  const marked = new Set(set.marked);
  for (const one of chosen) {
    if (isOn) marked.add(one);
    else marked.delete(one);
  }
  return focusOn({ ...set, marked }, id);
}

/** Marks everything from the focused image to this one, and goes there. */
export const extendMark = (set: ReviewSet, id: string): ReviewSet =>
  focusOn({ ...set, marked: new Set([...set.marked, ...between(set, set.focus, id)]) }, id);

/** The image that is so many places further, or null at an edge. */
export function neighbour({ ids, focus }: ReviewSet, step: number): string | null {
  const index = ids.indexOf(focus ?? '') + step;
  return ids[index] ?? null;
}

/** One by one: goes on past the end of the set. */
export function goOn(set: ReviewSet, rows: PostRow[]): ReviewSet {
  const next = neighbour(set, 1);
  if (next) return focusOn(set, next);
  const row = waiting(set, rows).at(0);
  return row ? focusOn({ ...set, ids: [...set.ids, row.id] }, row.id) : set;
}

/** The part of a set that grew in One by one that fits on the grid, with the focused image. */
export function asGrid(set: ReviewSet): ReviewSet {
  if (set.ids.length <= SET_SIZE) return set;
  const page = Math.floor(Math.max(0, set.ids.indexOf(set.focus ?? '')) / SET_SIZE);
  return { ...set, ids: set.ids.slice(page * SET_SIZE, (page + 1) * SET_SIZE) };
}

export const skip = (set: ReviewSet, ids: string[]): ReviewSet => ({
  ...set,
  skipped: new Set([...set.skipped, ...ids]),
});

export const lookAgain = (set: ReviewSet): ReviewSet => ({ ...set, skipped: new Set() });

/**
 * Puts what arrived in front. Marked images stay.
 *
 * @param isPinned the focused image also stays, in its place
 */
export function showArrived(
  kind: QueueKind,
  set: ReviewSet,
  rows: PostRow[],
  isPinned: boolean
): ReviewSet {
  const fresh = arrived(kind, set, rows).map(({ id }) => id);
  if (fresh.length === 0) return set;
  const place = isPinned && set.focus ? set.ids.indexOf(set.focus) : -1;
  const pinned = place >= 0 ? set.ids[place] : null;
  const mustStay = set.ids.filter((id) => id === pinned || set.marked.has(id));
  const room = Math.max(1, SET_SIZE - mustStay.length);
  const others = [...fresh, ...set.ids.filter((id) => !mustStay.includes(id))].slice(0, room);
  const chosen = new Set([...others, ...mustStay]);
  const ids = [...fresh, ...set.ids].filter((id) => chosen.has(id) && id !== pinned);
  if (pinned) ids.splice(place, 0, pinned);
  return {
    ...set,
    ids,
    focus: pinned ?? ids[0],
    newest: dateOf(kind, rows[0]),
  };
}

/** Puts refused images back in front, so that they are not overlooked. */
export const bringBack = (set: ReviewSet, ids: string[]): ReviewSet => ({
  ...set,
  ids: [...ids, ...set.ids.filter((id) => !ids.includes(id))].slice(
    0,
    Math.max(SET_SIZE, ids.length)
  ),
  focus: ids[0] ?? set.focus,
  isTouched: true,
});

/** The screen as it was before a decision. */
export const restoreSet = (set: ReviewSet, before: ReviewSet): ReviewSet => ({
  ...before,
  newest: set.newest > before.newest ? set.newest : before.newest,
});
