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
import { ApiError, onUnauthorized, request } from './request';

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const json = (status: number, body: unknown, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
const text = (status: number, body: string, type: string) =>
  new Response(body, { status, headers: { 'Content-Type': type } });

/** The result of a request, however long it waits. */
async function run(options?: Parameters<typeof request>[1]) {
  const result = request('/things', options).catch((error: ApiError) => error);
  await vi.runAllTimersAsync();
  return result as Promise<any>;
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  onUnauthorized(() => {});
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('reasons (M19)', () => {
  it.each([
    [
      'message',
      json(400, { error: 'Bad Request', message: 'Title is too long' }),
      'Title is too long',
    ],
    ['error', json(404, { error: 'Folder not found' }), 'Folder not found'],
    ['text', text(429, 'Too many batch requests', 'text/plain'), 'Too many batch requests'],
    ['a generic server error', json(500, { error: 'Internal server error' }), /went wrong/],
    ['a page of a proxy', text(502, '<html>Bad Gateway</html>', 'text/html'), /not available/],
    ['a limit without a reason', text(429, '', 'text/plain'), /Wait a few minutes/],
  ])('reads %s', async (_name, response, expected) => {
    fetchMock.mockImplementation(async () => response.clone());
    const error = await run();
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(response.status);
    expect(error.message).toMatch(expected);
  });

  it('explains a page with status 200 instead of showing a JSON error', async () => {
    fetchMock.mockImplementation(async () => text(200, '<!DOCTYPE html>', 'text/html'));
    expect((await run()).message).toMatch(/unexpected answer/);
  });

  it('accepts an empty answer', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await run({ method: 'DELETE' })).toBeUndefined();
  });
});

describe('timeouts and retries (M18)', () => {
  const hang = (_url: string, { signal }: RequestInit) =>
    new Promise<Response>((_resolve, reject) =>
      signal!.addEventListener('abort', () => reject(new Error('aborted')))
    );

  it('gives up when the server never answers, and does not try again', async () => {
    fetchMock.mockImplementation(hang);
    const error = await run();
    expect(error).toMatchObject({ status: 408 });
    expect(error.message).toMatch(/took too long/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says that a change without an answer may have worked', async () => {
    fetchMock.mockImplementation(hang);
    expect((await run({ method: 'POST' })).message).toMatch(/may still have worked/);
  });

  it('waits longer when asked to', async () => {
    fetchMock.mockImplementation(hang);
    const result = request('/slow', { method: 'PATCH', timeoutMs: 300_000 }).catch(() => 'failed');
    await vi.advanceTimersByTimeAsync(299_000);
    expect(fetchMock.mock.calls[0][1].signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe('failed');
  });

  it('tries a read three times at most, within a few seconds', async () => {
    fetchMock.mockImplementation(async () => json(500, {}));
    const start = Date.now();
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(Date.now() - start).toBeLessThan(3_000);
  });

  it('recovers from a lost connection', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('NetworkError'))
      .mockResolvedValue(json(200, [1]));
    expect(await run()).toEqual([1]);
  });

  it('never repeats a change', async () => {
    fetchMock.mockImplementation(async () => json(503, {}));
    await run({ method: 'POST' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits as long as a short Retry-After says', async () => {
    fetchMock
      .mockResolvedValueOnce(json(429, {}, { 'Retry-After': '4' }))
      .mockResolvedValue(json(200, 'ok'));
    const result = request('/things');
    await vi.advanceTimersByTimeAsync(3_900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(await result).toBe('ok');
  });

  it('does not ask again when Retry-After is long', async () => {
    fetchMock.mockImplementation(async () => json(503, {}, { 'Retry-After': '10' }));
    expect(await run()).toMatchObject({ status: 503, retryAfterMs: 10_000 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not ask again after a limit without a time', async () => {
    fetchMock.mockImplementation(async () => json(429, {}));
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

it('reports a 401 (H10), and nothing else', async () => {
  const handler = vi.fn();
  onUnauthorized(handler);
  fetchMock.mockImplementation(async () => json(403, {}));
  await run();
  expect(handler).not.toHaveBeenCalled();
  fetchMock.mockImplementation(async () => json(401, {}));
  await run({ method: 'POST' });
  expect(handler).toHaveBeenCalledTimes(1);
});

it('reports that DeviantArt has to be connected again, so that the banner comes', async () => {
  const handler = vi.fn();
  onUnauthorized(handler);
  fetchMock.mockImplementation(async () => json(409, { code: 'reconnect_needed' }));
  await run();
  expect(handler).toHaveBeenCalledTimes(1);
});
