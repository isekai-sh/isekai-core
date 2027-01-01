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
import type { PostDetail } from '@isekai/shared/api';
import { aFailedPost, inDays, inMinutes } from '@/fixtures/rows';
import { postKeys } from '@/lib/query-keys';
import { useSessionStore } from '@/stores/session';
import { closePosts, openPosts } from '@/test-helpers/posts-app';
import { act, screen, waitFor, within } from '@/test-helpers/test-utils';

afterEach(closePosts);

const LONG = Array.from({ length: 31 }, (_, index) => `tag${index + 1}`);
const tooManyTags: Partial<PostDetail> = {
  id: 'p',
  title: 'Lantern',
  state: 'failed',
  tags: LONG,
  problem: aFailedPost().problem,
};
const panel = async (name = 'Lantern') => within(await screen.findByRole('dialog', { name }));
const title = () => screen.findByRole('textbox', { name: 'Title' });
const isClosed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

describe('the post panel', () => {
  it('fixes too many tags and retries, all in one place', async () => {
    const { user, writes, tick } = openPosts('/posts/failed', { posts: [tooManyTags] });
    await user.click(await screen.findByRole('button', { name: 'Fix tags' }));
    const inside = await panel();
    expect(await inside.findByText(/^Failed today .*DeviantArt wants fewer tags$/)).toBeVisible();
    // The field that is wrong has the focus
    const tags = within(inside.getByRole('group', { name: 'Tags (31)' }));
    expect(tags.getByRole('textbox')).toHaveFocus();
    // It would be refused again
    expect(inside.getByRole('button', { name: 'Retry' })).toBeDisabled();
    expect(inside.getByText('DeviantArt allows at most 30 tags. Remove 1.')).toBeVisible();

    await user.click(tags.getByRole('button', { name: 'Keep the first 30' }));
    await user.click(inside.getByRole('button', { name: 'Save and retry' }));

    await waitFor(() => expect(writes()).toHaveLength(2));
    // First the text, then the post (X1)
    expect(writes().map(({ method, url }) => `${method} ${url}`)).toEqual([
      'PATCH /posts/p',
      'POST /posts/publish',
    ]);
    expect(writes()[0].body.tags).toEqual(LONG.slice(0, 30));
    expect(await inside.findByText('Going out now')).toBeInTheDocument();

    await tick();
    expect(await inside.findByText(/^Went out today/)).toBeInTheDocument();
    expect(await screen.findByText('Lantern is live on DeviantArt')).toBeInTheDocument();
  });

  it('saves the text before it asks for the time (X1)', async () => {
    const { user, writes } = openPosts('/posts/ready?post=p', {
      posts: [{ id: 'p', title: 'Lantern' }],
    });
    await user.type(await title(), ' 2');
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(
      await screen.findByRole('dialog', { name: 'Schedule Lantern 2 for mira' })
    ).toBeInTheDocument();
    expect(writes()).toMatchObject([{ method: 'PATCH', body: { title: 'Lantern 2' } }]);
  });

  it('does not go on when the text was not saved, and keeps it (M4)', async () => {
    const { user, api, writes, post } = openPosts('/posts/ready?post=p', {
      posts: [{ id: 'p', title: 'Lantern' }],
    });
    await user.type(await title(), ' 2');
    api.world.scenario = 'failing';
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(await screen.findByText(/^Not saved\./)).toBeInTheDocument();
    expect(await title()).toHaveValue('Lantern 2');
    expect(writes()).toHaveLength(1);

    api.world.scenario = 'empty';
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await title()).toHaveValue('Lantern');
    expect(post('p').title).toBe('Lantern');
  });

  it('never overwrites a field that is being edited, and shows the rest', async () => {
    const { user, data, post, queryClient, writes } = openPosts('/posts/ready?post=p', {
      posts: [{ id: 'p', title: 'Lantern', description: 'Old' }],
    });
    await user.type(await title(), ' 2');
    Object.assign(data.posts[0], { description: 'From an agent', version: '7' });
    await act(() => queryClient.invalidateQueries({ queryKey: postKeys.detail('p') }));
    expect(await title()).toHaveValue('Lantern 2');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('From an agent');

    // Another field changed meanwhile, which is no reason to ask
    data.posts[0].version = '8';
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(post('p').title).toBe('Lantern 2'));
    expect(post('p').description).toBe('From an agent');
    expect(writes().map(({ body }) => body.version)).toEqual(['7', '8']);
  });

  it('asks when the same field was changed elsewhere', async () => {
    const { user, data, post } = openPosts('/posts/ready?post=p', {
      posts: [{ id: 'p', title: 'Lantern' }],
    });
    await user.type(await title(), ' mine');
    Object.assign(data.posts[0], { title: 'Theirs', version: '2' });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('It was changed elsewhere meanwhile.')).toBeInTheDocument();
    expect(post('p').title).toBe('Theirs');
    await user.click(screen.getByRole('button', { name: 'Save mine' }));
    await waitFor(() => expect(post('p').title).toBe('Lantern mine'));
  });

  it('asks before unsaved text is lost, also with Back', async () => {
    const posts = [{ id: 'p', title: 'Lantern' }];
    const { user, writes, post } = openPosts('/posts/ready', { posts });
    await user.click(await screen.findByRole('button', { name: /^Lantern, / }));
    await user.type(await title(), '!');

    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Save your changes?');
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(await title()).toHaveValue('Lantern!');

    act(() => window.history.back());
    await user.click(await screen.findByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(window.location.search).toBe('?post=p'));
    expect(await title()).toHaveValue('Lantern!');
    expect(writes()).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Close' }));
    const question = within(await screen.findByRole('alertdialog'));
    await user.click(question.getByRole('button', { name: 'Save' }));
    await isClosed();
    expect(post('p').title).toBe('Lantern!');
  });

  it('goes to the next post with the arrows, but not while typing', async () => {
    const posts = ['A', 'B', 'C'].map((id, index) => ({
      id,
      title: id,
      keptAt: inMinutes(-index),
    }));
    const { user } = openPosts('/posts/ready', { posts });
    const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}, `) });
    await screen.findByText('A');
    await user.click(row('A'));
    await panel('A');
    await user.keyboard('{ArrowRight}');
    await user.keyboard('{ArrowRight}');
    await panel('C');
    await user.click(await title());
    await user.keyboard('{ArrowLeft}');
    await panel('C');
    await user.click(screen.getByRole('button', { name: 'Previous post' }));
    await panel('B');

    // Back at the row of the post that was open last, one step back in the history
    await user.keyboard('{Escape}');
    await isClosed();
    await waitFor(() => expect(row('B')).toHaveFocus());
    expect(window.location.search).toBe('');
  });

  it('goes on to the next failed post after a retry', async () => {
    const outage = { ...aFailedPost().problem!, fix: 'retry' as const, group: 'outage' };
    const posts = ['A', 'B'].map((id, index) => ({
      id,
      title: id,
      state: 'failed' as const,
      problem: { ...outage, at: inMinutes(-index - 1) },
    }));
    const { user } = openPosts('/posts/failed?post=A', { posts });
    const inside = await panel('A');
    await user.click(await inside.findByRole('button', { name: 'Retry' }));
    await inside.findByText('Going out now');
    await user.click(inside.getByRole('button', { name: 'Next post' }));
    await panel('B');
  });

  it('needs a title', async () => {
    const { user } = openPosts('/posts/ready?post=p', { posts: [{ id: 'p', title: 'Lantern' }] });
    await user.clear(await title());
    expect(screen.getByText('Enter a title.')).toBeInTheDocument();
    expect(screen.getByText('0/50')).toBeInTheDocument();
    for (const name of ['Save', 'Schedule']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('cannot send a post without an image', async () => {
    openPosts('/posts/ready?post=p', { posts: [{ id: 'p', title: 'Lantern', fileList: [] }] });
    expect(await screen.findByText(/It has no image/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schedule' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Publish to mira now' })).toBeDisabled();
  });

  it('only shows a post that is being sent or is out', async () => {
    const reason = 'It is published. Change it on DeviantArt.';
    openPosts('/posts/published?post=p', {
      posts: [
        {
          id: 'p',
          title: 'Lantern',
          state: 'published',
          publishedAt: inDays(-1),
          url: 'https://www.deviantart.com/mira/art/1',
          canEdit: false,
          cannotEditReason: reason,
        },
      ],
    });
    const inside = await panel();
    expect(await inside.findByText(reason)).toBeInTheDocument();
    expect(inside.queryByRole('textbox')).not.toBeInTheDocument();
    expect(inside.getByRole('link', { name: 'View on DeviantArt' })).toHaveAttribute(
      'href',
      'https://www.deviantart.com/mira/art/1'
    );
  });

  it('offers nothing while it is being sent', async () => {
    openPosts('/posts/ready?post=p', {
      posts: [
        {
          id: 'p',
          title: 'Lantern',
          state: 'sending',
          canEdit: false,
          cannotEditReason: 'It cannot be changed while it is being sent.',
        },
      ],
    });
    const inside = await panel();
    expect(
      await inside.findByText('It cannot be changed while it is being sent.')
    ).toBeInTheDocument();
    expect(
      inside.getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Close']);
  });

  it('has the questions about a post that may be live, and no Retry', async () => {
    const posts: Partial<PostDetail>[] = [
      {
        id: 'p',
        title: 'Lantern',
        state: 'failed',
        canEdit: false,
        problem: { text: 'It may already be live', fix: 'answer', group: 'x', at: inMinutes(-9) },
      },
    ];
    const { user, data } = openPosts('/posts/failed', { posts });
    data.posts[0].fileList[0].state = 'unknown';
    await user.click(await screen.findByRole('button', { name: 'Check' }));
    const inside = await panel();
    expect(await inside.findByLabelText('Its link on DeviantArt')).toBeInTheDocument();
    for (const name of ['Retry', 'Schedule']) {
      expect(inside.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    await user.click(inside.getByRole('button', { name: 'Delete for good' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('only original');
  });

  it('says that a post was deleted, or that it is of another account', async () => {
    const { api } = openPosts('/posts/ready?post=gone', { posts: [] });
    expect(await screen.findByText('This post was deleted.')).toBeInTheDocument();
    closePosts();

    const second = openPosts('/posts/ready', { scenario: 'full' });
    expect(api).not.toBe(second.api);
    const other = second.api.world.accounts[1].posts[0].id;
    expect(useSessionStore.getState().accounts).toHaveLength(2);
    act(() => {
      window.history.pushState(null, '', `/posts/ready?post=${other}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByRole('link', { name: 'Open it as kenji' })).toHaveAttribute(
      'href',
      `/@kenji/post/${other}`
    );
  });

  it('moves an image of a post to another place', async () => {
    const { user, post } = openPosts('/posts/ready', { posts: [{ id: 'p', title: 'Set' }] });
    const [file] = post('p').fileList;
    post('p').fileList = ['1', '2'].map((id) => ({ ...file, id, name: `${id}.png` }));
    await user.click(await screen.findByRole('button', { name: /^Set, / }));
    await user.click(await screen.findByRole('button', { name: 'Image 2, 2.png' }));
    await user.click(screen.getByRole('button', { name: 'Move this image forward' }));
    await waitFor(() => expect(post('p').fileList.map(({ id }) => id)).toEqual(['2', '1']));
  });

  it('warns before the page is left with unsaved text', async () => {
    const { user } = openPosts('/posts/ready?post=p', { posts: [{ id: 'p', title: 'Lantern' }] });
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await title();
    expect(leave()).toBe(false);
    await user.type(await title(), '!');
    expect(leave()).toBe(true);
    expect(vi.isFakeTimers()).toBe(true);
  });
});
