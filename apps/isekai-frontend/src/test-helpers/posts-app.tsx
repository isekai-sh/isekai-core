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

import { Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { PostPanel } from '@/components/post/PostPanel';
import { Toaster } from '@/components/ui/toaster';
import { FIXTURE_NOW, aPostDetail } from '@/fixtures/rows';
import type { Scenario } from '@/fixtures/world';
import { postKeys } from '@/lib/query-keys';
import { useSentPosts } from '@/lib/sent-posts';
import FailedPage from '@/pages/posts/FailedPage';
import PostLinkPage from '@/pages/posts/PostLinkPage';
import PostsLayout from '@/pages/posts/PostsLayout';
import PublishedPage from '@/pages/posts/PublishedPage';
import ReadyPage from '@/pages/posts/ReadyPage';
import TrashPage from '@/pages/posts/TrashPage';
import type { PostDetail } from '@isekai/shared/api';
import { signInToFakeApi } from './fake-api';
import { act, cleanup, render } from './test-utils';

/**
 * The Posts pages with the panel and the messages, as in the app, on the fake API. The clock is
 * Fri 1 Jan 2027, 18:00 GMT+7. Undo it with `closePosts`.
 */
export function openPosts(
  address: string,
  {
    posts,
    scenario = posts ? 'empty' : 'full',
  }: { posts?: Partial<PostDetail>[]; scenario?: Scenario } = {}
) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIXTURE_NOW);
  const fake = signInToFakeApi(scenario);
  for (const post of posts ?? []) fake.data.posts.push(aPostDetail(post));
  window.history.replaceState(null, '', address);
  const view = render(
    <>
      <Routes>
        <Route path="/posts" element={<PostsLayout />}>
          <Route path="ready" element={<ReadyPage />} />
          <Route path="coming" element={<p>Coming up page</p>} />
          <Route path="published" element={<PublishedPage />} />
          <Route path="failed" element={<FailedPage />} />
          <Route path="trash" element={<TrashPage />} />
        </Route>
        <Route path="/post/:id" element={<PostLinkPage />} />
        <Route path="*" element={<p>Another page</p>} />
      </Routes>
      <PostPanel />
      <Toaster />
    </>
  );
  return {
    ...fake,
    ...view,
    user: userEvent.setup(),
    /** The changes that were sent */
    writes: () => fake.sent.filter(({ method }) => method !== 'GET'),
    reads: () => fake.sent.filter(({ method }) => method === 'GET').map(({ url }) => url),
    post: (id: string) => fake.data.posts.find((post) => post.id === id)!,
    /** What happens every 10 seconds */
    tick: (seconds = 10) =>
      act(async () => {
        vi.setSystemTime(Date.now() + seconds * 1000);
        await view.queryClient.refetchQueries({ queryKey: postKeys.counts });
      }),
  };
}

export function closePosts(): void {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useSentPosts.setState({}, true);
  localStorage.clear();
}
