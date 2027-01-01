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
import { addRows, olderThanPage, refreshQueue, type Queue } from './waiting-images';

/** Number 100 is newer than number 1. */
const image = (number: number, changes = {}) =>
  aPost({ id: `${number}`, state: 'review', keptAt: null, addedAt: inMinutes(number), ...changes });
const range = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => image(from - index));
const ids = (queue: Queue) => queue.rows.map(({ id }) => Number(id));
const nothing = { ids: [], rows: [] };
const none = new Set<string>();

describe('the queue of Review', () => {
  const loaded: Queue = { rows: range(100, 41), next: 'after-41', total: 100 };

  it('adds what is new without loading the rest again', () => {
    const page = { items: range(103, 84), next: 'after-84', total: 103 };
    const queue = refreshQueue('review', loaded, page, nothing, none);
    expect(ids(queue)).toEqual(range(103, 41).map(({ id }) => Number(id)));
    expect(queue).toMatchObject({ next: 'after-41', total: 103 });
  });

  it('drops what was decided elsewhere, also below the newest page if that was asked', () => {
    const page = { items: range(100, 81).filter(({ id }) => id !== '95'), next: 'x', total: 98 };
    const asked = olderThanPage('review', loaded, page, new Set(['95', '60', '59']));
    expect(asked).toEqual(['60', '59']);
    const queue = refreshQueue(
      'review',
      loaded,
      page,
      { ids: asked, rows: [image(60), image(59, { state: 'ready' })] },
      none
    );
    expect(ids(queue)).toContain(60);
    expect(ids(queue)).not.toContain(59);
    expect(ids(queue)).not.toContain(95);
  });

  it('leaves no gap when more arrived than fit on a page', () => {
    const page = { items: range(200, 181), next: 'after-181', total: 200 };
    let queue = refreshQueue('review', loaded, page, nothing, none);
    expect(queue.next).toBe('after-181');
    queue = { ...addRows('review', queue, range(180, 91)), next: 'after-91' };
    expect(ids(queue)).toEqual(range(200, 41).map(({ id }) => Number(id)));
  });

  it('finds an image that came back in the middle', () => {
    const whole: Queue = {
      rows: range(100, 1).filter(({ id }) => id !== '20'),
      next: null,
      total: 99,
    };
    const page = { items: range(100, 81), next: 'after-81', total: 100 };
    expect(refreshQueue('review', whole, page, nothing, none).next).toBe('after-81');
  });

  it('ignores an answer that still has an image that was just decided', () => {
    const page = { items: range(100, 81), next: 'x', total: 100 };
    const queue = refreshQueue('review', loaded, page, nothing, new Set(['100']));
    expect(ids(queue)[0]).toBe(99);
  });
});
