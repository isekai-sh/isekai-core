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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { aPostDetail, inMinutes } from '@/fixtures/rows';
import { postKeys } from '@/lib/query-keys';
import type { ListQuery } from '@/lib/post-lists';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { createTestQueryClient } from '@/test-helpers/test-utils';
import { usePostList } from './usePostList';

async function setUp(count: number, query: ListQuery = { tab: 'ready' }) {
  const fake = signInToFakeApi('empty');
  const add = (id: string, minutes: number) => {
    const at = inMinutes(minutes);
    fake.data.posts.push(aPostDetail({ id, title: id, addedAt: at, keptAt: at }));
  };
  for (let index = 0; index < count; index++) add(`p${index}`, -index);
  const client = createTestQueryClient();
  const view = renderHook(({ query }) => usePostList(query), {
    initialProps: { query },
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(view.result.current.isPending).toBe(false));
  await act(() => client.refetchQueries({ queryKey: postKeys.counts }));
  const lists = () => fake.sent.map(({ url }) => url).filter((url) => url.startsWith('/posts?'));
  return {
    ...fake,
    ...view,
    client,
    add,
    lists,
    ids: () => view.result.current.posts.map(({ id }) => id),
    tick: () => act(() => client.refetchQueries({ queryKey: postKeys.counts })),
  };
}

describe('usePostList stays current', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('loads only what is new, and keeps every loaded page (M20)', async () => {
    const { result, add, ids, tick, lists, data } = await setUp(100);
    await act(async () => void (await result.current.fetchNextPage()));
    await waitFor(() => expect(ids()).toHaveLength(96));
    const before = lists().length;

    add('new', 5);
    data.posts.splice(
      data.posts.findIndex(({ id }) => id === 'p3'),
      1
    );
    await tick();

    await waitFor(() => expect(ids()[0]).toBe('new'));
    expect(ids()).toHaveLength(96);
    expect(ids()).not.toContain('p3');
    expect(ids()).toContain('p95');
    expect(result.current.total).toBe(100);
    const asked = lists().slice(before);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain('ids=');
    expect(asked[1]).toContain('newerThan=p0');
  });

  it('asks for nothing while nothing changed', async () => {
    const { tick, lists } = await setUp(5);
    const before = lists().length;
    await tick();
    await tick();
    expect(lists()).toHaveLength(before);
  });

  it('shows a post that went out as gone, without a click', async () => {
    const { data, ids, tick } = await setUp(3);
    Object.assign(data.posts[0], { state: 'published', publishedAt: inMinutes(0) });
    await tick();
    await waitFor(() => expect(ids()).toEqual(['p1', 'p2']));
  });

  it('finds a post that came back into the middle', async () => {
    const { add, ids, tick } = await setUp(3);
    add('back', -1.5);
    await tick();
    await waitFor(() => expect(ids()).toEqual(['p0', 'p1', 'back', 'p2']));
  });

  it('fills an empty list by itself', async () => {
    const { add, ids, tick } = await setUp(0);
    add('first', 0);
    await tick();
    await waitFor(() => expect(ids()).toEqual(['first']));
  });

  it('keeps the rows and says why they may be old, then recovers', async () => {
    const { api, result, ids, tick } = await setUp(3);
    api.world.scenario = 'failing';
    await tick();
    expect(ids()).toHaveLength(3);
    expect(result.current.refreshError).toMatchObject({ status: 500 });

    api.world.scenario = 'empty';
    await tick();
    await waitFor(() => expect(result.current.refreshError).toBeNull());
  });

  it('starts again with one page when it is opened the next time', async () => {
    const { result, rerender, lists, ids } = await setUp(100);
    await act(async () => void (await result.current.fetchNextPage()));
    await waitFor(() => expect(ids()).toHaveLength(96));

    rerender({ query: { tab: 'failed' } });
    await waitFor(() => expect(ids()).toHaveLength(0));
    const before = lists().length;
    rerender({ query: { tab: 'ready' } });
    await waitFor(() => expect(ids()).toHaveLength(48));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(lists().slice(before)).toEqual(['/posts?tab=ready']);
  });
});
