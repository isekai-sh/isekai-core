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

import { describe, expect, it } from 'vitest';
import { aPost, inMinutes } from '@/fixtures/rows';
import {
  arrived,
  asGrid,
  bringBack,
  EMPTY_SET,
  extendMark,
  fill,
  focusOn,
  goOn,
  SET_SIZE,
  showArrived,
  skip,
  toggleMark,
} from './review-set';

const image = (number: number) =>
  aPost({ id: `${number}`, state: 'review', addedAt: inMinutes(number) });
const range = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => image(from - index));
const without = (rows: ReturnType<typeof range>, ...ids: string[]) =>
  rows.filter(({ id }) => !ids.includes(id));

describe('a set', () => {
  const rows = range(100, 1);
  const set = fill('review', EMPTY_SET, rows);

  it('has the newest 24, with the first one focused', () => {
    expect(set.ids).toHaveLength(SET_SIZE);
    expect(set).toMatchObject({ focus: '100' });
  });

  it('goes to the next image after a decision, never to the first', () => {
    const next = fill('review', focusOn(set, '90'), without(rows, '90'));
    expect(next.focus).toBe('89');
    expect(next.ids).toHaveLength(SET_SIZE);
    expect(next.ids.at(-1)).toBe('76');
  });

  it('goes to the one before after the last', () => {
    const last = range(5, 1);
    const five = focusOn(fill('review', EMPTY_SET, last), '1');
    expect(fill('review', five, without(last, '1')).focus).toBe('2');
  });

  it('goes to the newly filled place when the last place of a full set is skipped', () => {
    expect(fill('review', skip(focusOn(set, '77'), ['77']), rows).focus).toBe('76');
  });

  it('adds new images at its end while it has room', () => {
    const few = fill('review', EMPTY_SET, range(5, 1));
    expect(fill('review', few, range(6, 1)).ids).toEqual(['5', '4', '3', '2', '1', '6']);
  });

  it('does not move for new images when it is full', () => {
    const more = range(103, 1);
    expect(fill('review', set, more)).toBe(set);
    expect(arrived('review', set, more).map(({ id }) => id)).toEqual(['103', '102', '101']);
  });

  it('puts new ones in front and leaves the focused image in its place', () => {
    const next = showArrived('review', focusOn(set, '95'), range(103, 1), true);
    expect(next.ids.slice(0, 7)).toEqual(['103', '102', '101', '100', '99', '95', '98']);
    expect(next.ids).toHaveLength(SET_SIZE);
    expect(arrived('review', next, range(103, 1))).toEqual([]);
  });

  it('never drops a marked image for a new one', () => {
    const marked = toggleMark(set, '77');
    const next = showArrived('review', marked, range(103, 1), false);
    expect(next.ids).toContain('77');
    expect(next.ids).toHaveLength(SET_SIZE);
  });

  it('marks a range with Shift, by click and by arrow', () => {
    const clicked = toggleMark(toggleMark(set, '98'), '95', true);
    expect([...clicked.marked]).toEqual(['98', '97', '96', '95']);
    expect([...extendMark(focusOn(set, '98'), '97').marked]).toEqual(['98', '97']);
  });

  it('goes on past its end in One by one, and is cut to size for the grid', () => {
    let one = focusOn(set, '77');
    one = goOn(one, rows);
    expect(one.focus).toBe('76');
    expect(asGrid(one).ids).toEqual(['76']);
    expect(fill('review', asGrid(one), rows).ids).toHaveLength(SET_SIZE);
  });

  it('shows refused images first', () => {
    expect(bringBack(set, ['120']).ids.slice(0, 2)).toEqual(['120', '100']);
  });
});
