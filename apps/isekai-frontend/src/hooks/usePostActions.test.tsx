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
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { aPostDetail, inMinutes, toRow } from '@/fixtures/rows';
import { notify } from '@/components/shared/notify';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { createTestQueryClient } from '@/test-helpers/test-utils';
import { usePostActions } from './usePostActions';
import { usePostList } from './usePostList';

vi.mock('@/components/shared/notify', () => ({ notify: vi.fn() }));

const soon = (minutes: number) => inMinutes(minutes, new Date());

function setUp(tab: 'review' | 'ready' | 'coming' | 'failed' = 'ready') {
  const fake = signInToFakeApi();
  const client = createTestQueryClient();
  const { result } = renderHook(() => ({ list: usePostList({ tab }), do: usePostActions() }), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const writes = () => fake.sent.filter(({ method }) => method !== 'GET');
  const post = (id: string) => fake.data.posts.find((candidate) => candidate.id === id)!;
  const ids = (state: string, count = Infinity) =>
    fake.data.posts
      .filter((candidate) => candidate.state === state)
      .slice(0, count)
      .map(({ id }) => id);
  return { ...fake, result, writes, post, ids };
}
const lastUndo = () => vi.mocked(notify).mock.lastCall![1]!.undo!;

describe('usePostActions', () => {
  beforeEach(() => vi.mocked(notify).mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it('sends at most 100 posts at a time and joins the answers', async () => {
    const { result, writes, ids } = setUp('review');
    const chosen = ids('review');
    expect(chosen.length).toBeGreaterThan(100);

    const answer = await act(() => result.current.do.keep(chosen, ['forest']));

    expect(writes().map(({ body }) => body.ids.length)).toEqual([100, chosen.length - 100]);
    expect(writes()[0].body.addTags).toEqual(['forest']);
    expect(answer.posts).toHaveLength(chosen.length);
    expect(notify).toHaveBeenCalledWith(`${chosen.length} posts approved`, expect.anything());
  });

  it('names the account of the tab in every request', async () => {
    const { result, sent, ids } = setUp();
    await act(() => result.current.do.reject(ids('ready', 1)));
    expect(sent.every(({ headers }) => headers['X-Isekai-Account'] === 'account-mira')).toBe(true);
  });

  it('shows the answer in the list at once: a post that left is gone', async () => {
    const { result, ids } = setUp();
    await waitFor(() => expect(result.current.list.posts.length).toBeGreaterThan(0));
    const [first] = result.current.list.posts;
    const total = result.current.list.total!;
    expect(ids('ready')).toContain(first.id);

    await act(() => result.current.do.reject([first.id]));

    expect(result.current.list.posts.map(({ id }) => id)).not.toContain(first.id);
    expect(result.current.list.total).toBe(total - 1);
  });

  it('keeps the refused posts with their reasons', async () => {
    const { result, ids } = setUp();
    const [good] = ids('ready', 1);
    const [live] = ids('published', 1);

    const answer = await act(() =>
      result.current.do.schedule([
        { id: good, at: soon(60) },
        { id: live, at: soon(60) },
      ])
    );

    expect(answer.posts.map(({ id }) => id)).toEqual([good]);
    expect(result.current.do.refused).toEqual([
      expect.objectContaining({ id: live, reason: 'It cannot be scheduled now' }),
    ]);
  });

  it('does not throw when the server is down, and tries no further chunk', async () => {
    const { result, api, ids, writes } = setUp('review');
    const chosen = ids('review', 150);
    api.world.scenario = 'failing';

    const answer = await act(() => result.current.do.keep(chosen));

    expect(writes()).toHaveLength(1);
    expect(answer.posts).toEqual([]);
    expect(answer.refused.map(({ id }) => id)).toEqual(chosen);
    expect(notify).not.toHaveBeenCalled();
  });

  it('names refused posts also when the server did not answer', async () => {
    const { result, api } = setUp();
    await waitFor(() => expect(result.current.list.posts.length).toBeGreaterThan(0));
    const [first] = result.current.list.posts;
    api.world.scenario = 'failing';
    await act(() => result.current.do.reject([first.id]));
    expect(result.current.do.refused[0].title).toBe(first.title);
  });

  it('waits for the limit per minute and goes on with a large selection', async () => {
    const { result, ids, writes, post } = setUp('review');
    const chosen = ids('review', 150);
    const answer = globalThis.fetch;
    let limited = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const isSecond = init?.method === 'POST' && JSON.parse(String(init.body)).ids?.length === 50;
      if (!isSecond || limited > 0) return answer(url, init);
      limited++;
      return new Response('{"code":"limit","message":"Too many requests"}', {
        status: 429,
        headers: { 'Retry-After': '1' },
      });
    });

    const done = await act(() => result.current.do.keep(chosen));

    expect(limited).toBe(1);
    expect(done.refused).toEqual([]);
    expect(writes()).toHaveLength(2);
    expect(post(chosen[149]).state).toBe('ready');
  });

  it('sets folders, and Undo puts back the old ones', async () => {
    const { result, post, ids } = setUp();
    const [id] = ids('ready', 1);
    const before = [...post(id).folderIds];
    await act(() => result.current.do.edit([id], { folderIds: ['f1'] }));
    expect(post(id).folderIds).toEqual(['f1']);
    await act(() => lastUndo()());
    expect(post(id).folderIds).toEqual(before);
  });

  describe('Undo', () => {
    it('puts back old times, and posts without one into Ready', async () => {
      const { result, post, ids } = setUp('coming');
      const [timed] = ids('scheduled', 1);
      const [ready] = ids('ready', 1);
      const before = post(timed).goesOutAt;

      await act(() =>
        result.current.do.schedule([
          { id: timed, at: soon(60) },
          { id: ready, at: soon(90) },
        ])
      );
      expect(post(ready).state).toBe('scheduled');
      await act(() => lastUndo()());

      expect(post(timed).goesOutAt).toBe(before);
      expect(post(ready)).toMatchObject({ state: 'ready', goesOutAt: null });
    });

    it('puts back what Unschedule took', async () => {
      const { result, post, ids } = setUp('coming');
      const [timed] = ids('scheduled', 1);
      const before = post(timed).goesOutAt;
      await act(() => result.current.do.unschedule([timed]));
      expect(post(timed).state).toBe('ready');
      await act(() => lastUndo()());
      expect(post(timed)).toMatchObject({ state: 'scheduled', goesOutAt: before });
    });

    it('takes back Keep with its tags, Reject and an edit', async () => {
      const { result, post, ids } = setUp('review');
      const [id] = ids('review', 1);
      const tags = [...post(id).tags];

      await act(() => result.current.do.keep([id], ['forest']));
      expect(post(id)).toMatchObject({ state: 'ready', tags: [...tags, 'forest'] });
      await act(() => lastUndo()());
      expect(post(id)).toMatchObject({ state: 'review', lookedAt: false, tags });

      await act(() => result.current.do.reject([id]));
      expect(post(id).state).toBe('trash');
      await act(() => lastUndo()());
      expect(post(id).state).toBe('review');

      await act(() => result.current.do.edit([id], { removeTags: [tags[0]] }));
      expect(post(id).tags).toEqual(tags.slice(1));
      await act(() => lastUndo()());
      expect(post(id).tags).toEqual(tags);
    });
  });

  it('tries a post for subscribers again in its own way', async () => {
    const { result, data, writes } = setUp('failed');
    const problem = { text: 'x', fix: 'retry', group: 'x', at: soon(-5) } as const;
    const publicOne = aPostDetail({ id: 'public', state: 'failed', problem });
    const forReaders = aPostDetail({ ...publicOne, id: 'tall', audience: { tiers: ['Tall'] } });
    data.posts.push(publicOne, forReaders);

    const answer = await act(() => result.current.do.retry([toRow(publicOne), toRow(forReaders)]));

    expect(writes().map(({ url }) => url)).toEqual([
      '/posts/publish',
      '/posts/tall/retry-subscriber',
    ]);
    expect(answer.posts.map(({ state }) => state)).toEqual(['sending', 'waiting_helper']);
  });

  it('sends nothing for an empty selection', async () => {
    const { result, writes } = setUp();
    await act(() => result.current.do.publish([]));
    expect(writes()).toEqual([]);
  });
});
