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

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useSelection } from './useSelection';

const start = (ids = ['a', 'b', 'c', 'd'], filter = '') => {
  const view = renderHook(({ ids, filter }) => useSelection(ids, filter), {
    initialProps: { ids, filter },
  });
  return { ...view, chosen: () => view.result.current.ids.sort().join('') };
};

describe('useSelection', () => {
  it('chooses and unchooses one, or everything in between with Shift', () => {
    const { result, chosen } = start();
    act(() => result.current.toggle('b'));
    act(() => result.current.toggle('d', { shiftKey: true }));
    expect(chosen()).toBe('bcd');

    act(() => result.current.toggle('c', { shiftKey: true }));
    expect(chosen()).toBe('b');
  });

  it('drops a post that leaves the list and keeps the others', () => {
    const { result, rerender, chosen } = start();
    act(() => result.current.selectAll());
    rerender({ ids: ['new', 'a', 'c', 'd'], filter: '' });
    expect(chosen()).toBe('acd');
  });

  it('keeps posts that are not loaded yet', () => {
    const { result, rerender, chosen } = start(['a', 'b']);
    act(() => result.current.selectAll(['a', 'b', 'c', 'd']));
    rerender({ ids: ['a', 'b', 'c'], filter: '' });
    expect(result.current.count).toBe(4);
    rerender({ ids: ['a', 'b'], filter: '' });
    expect(chosen()).toBe('abd');
  });

  it('starts over with another filter', () => {
    const { result, rerender } = start();
    act(() => result.current.selectAll());
    rerender({ ids: ['a', 'b'], filter: 'lantern' });
    expect(result.current.count).toBe(0);
  });

  it('leaves only the refused ones', () => {
    const { result, chosen } = start();
    act(() => result.current.selectAll());
    act(() => result.current.keep(['c']));
    expect(chosen()).toBe('c');
  });
});
