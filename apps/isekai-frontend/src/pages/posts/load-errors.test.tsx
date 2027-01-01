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
import userEvent from '@testing-library/user-event';
import { aPost } from '@/fixtures/rows';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { screen, waitFor } from '@/test-helpers/test-utils';
import FailedPage from './FailedPage';
import PostLinkPage from './PostLinkPage';
import PublishedPage from './PublishedPage';
import ReadyPage from './ReadyPage';
import TrashPage from './TrashPage';

afterEach(() => vi.unstubAllGlobals());

describe('posts that cannot be loaded (H11)', () => {
  it.each([
    ['Ready', <ReadyPage />, /No Ready images/],
    ['Published', <PublishedPage />, /Nothing was published/],
    ['Failed', <FailedPage />, /Nothing failed/],
    ['Trash', <TrashPage />, /Trash is empty/],
  ])('%s shows the reason and Retry, not an empty list', async (_, page, empty) => {
    const outage = startOutage({ items: [], next: null, total: 0 });
    renderAt('/', '/', page);
    await expectReasonAndRetry(outage, 'Posts could not be loaded', empty);
  });

  it('a post is deleted only when the server says so', async () => {
    const outage = startOutage({ error: 'Not found' }, 404);
    renderAt('/post/1', '/post/:id', <PostLinkPage />);
    await expectReasonAndRetry(outage, 'This post could not be loaded', /was deleted/);
  });
});

describe('the next page of a list', () => {
  const Original = globalThis.IntersectionObserver;
  beforeEach(() => {
    let isInView: (() => void) | undefined;
    globalThis.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        isInView = () => callback([{ isIntersecting: true } as any], this as any);
      }
      // The end of the list stays in view, as with a short list
      observe() {
        queueMicrotask(() => isInView?.());
      }
      disconnect() {
        isInView = undefined;
      }
    } as any;
  });
  afterEach(() => {
    globalThis.IntersectionObserver = Original;
  });

  it('is asked for once, then on request', async () => {
    let isDown = true;
    const pageTwo: string[] = [];
    const answer = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'Retry-After': '10' } });
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.includes('cursor=')) {
        return answer(200, { items: [aPost({ id: '1', title: 'First' })], next: 'x', total: 2 });
      }
      pageTwo.push(url);
      return isDown
        ? answer(503, { message: 'The server is down' })
        : answer(200, { items: [aPost({ id: '2', title: 'Second' })], next: null, total: 2 });
    });
    renderAt('/', '/', <ReadyPage />);

    expect(await screen.findByText('The rest could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('First')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pageTwo).toHaveLength(1);

    isDown = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Second')).toBeInTheDocument());
  });
});
