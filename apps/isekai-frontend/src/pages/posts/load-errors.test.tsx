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
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { closePosts, openPosts } from '@/test-helpers/posts-app';
import { screen } from '@/test-helpers/test-utils';
import PostLinkPage from './PostLinkPage';

describe('posts that cannot be loaded (H11)', () => {
  afterEach(closePosts);

  it.each([
    ['ready', /No Ready images/],
    ['published', /Nothing was published/],
    ['failed', /Nothing failed/],
    ['trash', /Trash is empty/],
  ])('%s shows the reason and Retry, not an empty list', async (tab, empty) => {
    const { api, user } = openPosts(`/posts/${tab}`, { scenario: 'failing' });
    expect(await screen.findByText('Posts could not be loaded')).toBeInTheDocument();
    expect(screen.getByText(/Something went wrong on the server/)).toBeInTheDocument();
    expect(screen.queryByText(empty)).not.toBeInTheDocument();

    api.use('empty');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(empty)).toBeInTheDocument();
  });

  it('a post is deleted only when the server says so', async () => {
    const outage = startOutage({ error: 'Not found' }, 404);
    renderAt('/post/1', '/post/:id', <PostLinkPage />);
    await expectReasonAndRetry(outage, 'This post could not be loaded', /was deleted/);
    vi.unstubAllGlobals();
  });
});

describe('the next page of a list', () => {
  const Original = globalThis.IntersectionObserver;
  afterEach(() => {
    globalThis.IntersectionObserver = Original;
    closePosts();
  });

  /** The end of the list is in view or not */
  function observe(isInView: boolean) {
    globalThis.IntersectionObserver = class {
      private isOn = true;
      constructor(private callback: IntersectionObserverCallback) {}
      observe() {
        queueMicrotask(() => {
          const entry = { isIntersecting: isInView } as IntersectionObserverEntry;
          if (this.isOn) this.callback([entry], this as unknown as IntersectionObserver);
        });
      }
      disconnect() {
        this.isOn = false;
      }
      unobserve() {}
    } as unknown as typeof IntersectionObserver;
  }
  const many = Array.from({ length: 60 }, (_, index) => ({ id: `p${index}`, title: `N${index}` }));

  it('is not loaded before its end is reached', async () => {
    observe(false);
    const { reads } = openPosts('/posts/ready', { posts: many });
    expect(await screen.findAllByRole('checkbox', { name: /^Select N/ })).toHaveLength(48);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads().filter((url) => url.startsWith('/posts?'))).toHaveLength(1);
  });

  it('is asked for once after a failure, then on request', async () => {
    observe(true);
    const { user, reads } = openPosts('/posts/ready', { posts: many });
    const answer = globalThis.fetch;
    let isDown = true;
    const nextPages = () => reads().filter((url) => url.includes('cursor=')).length;
    let refused = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!isDown || !url.includes('cursor=')) return answer(url, init);
      refused++;
      return new Response('{"message":"Down"}', { status: 503, headers: { 'Retry-After': '10' } });
    });

    expect(await screen.findByText('The rest could not be loaded')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(refused).toBe(1);
    expect(screen.getAllByRole('checkbox', { name: /^Select N/ })).toHaveLength(48);

    isDown = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await vi.waitFor(() =>
      expect(screen.getAllByRole('checkbox', { name: /^Select N/ })).toHaveLength(60)
    );
    expect(nextPages()).toBe(1);
  });
});
