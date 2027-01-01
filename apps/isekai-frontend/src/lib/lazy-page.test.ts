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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPage, PageLoadError } from './lazy-page';

const reload = vi.fn();
const original = window.location;
const missing = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));

/** The error of the page, after the wait for the reload */
async function fail() {
  const result = loadPage(missing).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(5_000);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  reload.mockReset();
  sessionStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('<html>'))
  );
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { href: 'http://isekai.test/@mira/sales', reload },
  });
});
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: original });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a page whose code is gone', () => {
  it('opens in the new version after an update, without going in circles', async () => {
    expect(await fail()).toBeInstanceOf(PageLoadError);
    expect(reload).toHaveBeenCalledTimes(1);

    await fail();
    expect(reload).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await fail();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('stays when the server is away, so that the window is not empty', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await fail()).toMatchObject({ message: expect.stringContaining('did not answer') });
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload by itself where it could not remember that', async () => {
    const getItem = () => {
      throw new Error('denied');
    };
    vi.stubGlobal('sessionStorage', { getItem });
    await fail();
    expect(reload).not.toHaveBeenCalled();
  });
});
