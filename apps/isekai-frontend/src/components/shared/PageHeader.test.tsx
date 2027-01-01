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

import { useState } from 'react';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { act, fireEvent, render, screen } from '@/test-helpers/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PageHeader } from './PageHeader';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps every letter when the page answers later than the next key', () => {
  signInToFakeApi();
  const onSearch = vi.fn();
  function Page() {
    const [search, setSearch] = useState('');
    const change = (text: string) => {
      onSearch(text);
      setTimeout(() => setSearch(text), 150);
    };
    return <PageHeader title="Posts" search={{ value: search, onChange: change }} />;
  }
  render(<Page />);
  const field = screen.getByRole('searchbox');
  for (const text of ['s', 'sp', 'spi', 'spir', 'spirit']) {
    fireEvent.change(field, { target: { value: text } });
    act(() => void vi.advanceTimersByTime(120));
    expect(field).toHaveValue(text);
  }
  act(() => void vi.advanceTimersByTime(1_000));
  expect(field).toHaveValue('spirit');
  // One search, not one for each letter
  expect(onSearch.mock.calls).toEqual([['spirit']]);
});
