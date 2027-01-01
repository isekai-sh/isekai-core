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

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/deviantart.js', () => ({ refreshTokenIfNeeded: vi.fn() }));

import { galleriesRouter } from './galleries.js';
import { refreshTokenIfNeeded } from '../lib/deviantart.js';

const mockFetch = vi.fn();
global.fetch = mockFetch as any;

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const page = (ids: string[], next?: number) =>
  ok({ results: ids.map((folderid) => ({ folderid })), has_more: !!next, next_offset: next });

async function call(
  method: string,
  path: string,
  { params = {}, body = {}, query = {} }: Record<string, any> = {}
) {
  const layer = (galleriesRouter as any).stack.find(
    (candidate: any) => candidate.route?.path === path && candidate.route.methods[method]
  );
  let status = 200;
  let answer: any;
  const res = {
    status: (code: number) => ((status = code), res),
    json: (value: unknown) => ((answer = value), res),
  };
  await layer.route.stack.at(-1).handle({ user: { id: 'artist' }, params, body, query }, res);
  return { status, body: answer };
}

const sent = () =>
  mockFetch.mock.calls.map(([url, init]) => ({
    url: String(url),
    form: Object.fromEntries(new URLSearchParams(init.body ?? '')),
  }));

const moves = () =>
  sent()
    .filter(({ url }) => url.endsWith('/update_order'))
    .map(({ form }) => [form.folderid, Number(form.position)]);

/** What DeviantArt does with these moves */
function apply(order: string[]) {
  for (const [folderid, position] of moves() as [string, number][]) {
    order.splice(order.indexOf(folderid), 1);
    order.splice(position, 0, folderid);
  }
  return order;
}

beforeEach(() => {
  mockFetch.mockReset();
  vi.mocked(refreshTokenIfNeeded).mockResolvedValue('token');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('folders', () => {
  it('gives at most 50 folders at once and says that there are more', async () => {
    mockFetch.mockResolvedValue(page(['a'], 50));
    const { body } = await call('get', '/all', { query: { limit: '100' } });

    expect(sent()[0].url).toContain('limit=50');
    expect(body).toMatchObject({ hasMore: true, nextOffset: 50 });
  });

  it('asks for the newest posts of a folder first', async () => {
    mockFetch.mockResolvedValue(ok({ results: [], has_more: false }));
    await call('get', '/:folderId', { params: { folderId: 'f 1' }, query: { limit: '50' } });

    expect(sent()[0].url).toContain('/gallery/f%201?');
    expect(sent()[0].url).toContain('mode=newest');
    expect(sent()[0].url).toContain('limit=24');
  });

  it('saves a cleared description and a new name (H13)', async () => {
    mockFetch.mockResolvedValue(ok({ success: true }));
    await call('patch', '/folders/:folderId', {
      params: { folderId: 'f1' },
      body: { foldername: 'New name', description: '' },
    });

    expect(sent()[0].form).toEqual({ folderid: 'f1', foldername: 'New name', description: '' });
  });

  it.each([
    [401, 502, /Reconnect it in Settings/],
    [403, 502, /Reconnect it in Settings/],
    [429, 429, /slow down/],
    [500, 502, /^Upstream unavailable$/],
    [400, 400, /^Upstream unavailable$/],
  ])('answers a %s of DeviantArt with %s and a reason', async (theirs, ours, message) => {
    mockFetch.mockResolvedValue(new Response('Upstream unavailable', { status: theirs }));

    await expect(call('get', '/all')).rejects.toMatchObject({
      statusCode: ours,
      message: expect.stringMatching(message),
    });
  });

  it('says that DeviantArt did not answer', async () => {
    mockFetch.mockRejectedValue(new Error('timeout'));
    await expect(
      call('delete', '/folders/:folderId', { params: { folderId: 'a' } })
    ).rejects.toThrow('DeviantArt did not answer');
  });
});

describe('the order of folders', () => {
  const reorder = (folderids: string[]) => call('patch', '/folders/order', { body: { folderids } });

  /** 120 folders in pages of 50, as DeviantArt sends them */
  const ids = Array.from({ length: 120 }, (_, index) => `f${index}`);
  const serve = () =>
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes('/update_order')) return ok({ success: true });
      const offset = Number(new URL(url).searchParams.get('offset'));
      return page(ids.slice(offset, offset + 50), offset + 50 < 120 ? offset + 50 : undefined);
    });

  it('moves one of 120 folders with one request', async () => {
    serve();
    const wanted = ['f119', ...ids.slice(0, 119)];
    const { body } = await reorder(wanted);

    expect(moves()).toEqual([['f119', 0]]);
    expect(body).toMatchObject({ updated: 1 });
  });

  it('ends with the asked order, also when a move shifts others', async () => {
    serve();
    const wanted = [...ids.slice(0, 6)].reverse().concat(ids.slice(6));
    await reorder(wanted);

    expect(apply([...ids])).toEqual(wanted);
  });

  it('leaves folders that were not named where they are', async () => {
    serve();
    await reorder(['f2', 'f1']);

    expect(apply([...ids]).slice(0, 3)).toEqual(['f0', 'f2', 'f1']);
  });

  it('sends nothing for the order that is there', async () => {
    serve();
    const { body } = await reorder(ids);

    expect(moves()).toEqual([]);
    expect(body).toMatchObject({ updated: 0 });
  });

  it('says when only a part was saved', async () => {
    let done = 0;
    mockFetch.mockImplementation(async (url: string) => {
      if (!url.includes('/update_order')) return page(['a', 'b', 'c']);
      return done++ ? new Response('Nope', { status: 500 }) : ok({});
    });

    await expect(reorder(['c', 'b', 'a'])).rejects.toThrow(
      'Only part of the new order was saved (1 of 2 moves). Nope'
    );
  });
});
