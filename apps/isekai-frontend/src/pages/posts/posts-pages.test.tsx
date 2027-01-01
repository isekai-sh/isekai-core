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
import { FIXTURE_NOW, aFailedPost, aPostDetail, inDays, inMinutes } from '@/fixtures/rows';
import { closePosts, openPosts } from '@/test-helpers/posts-app';
import { screen, waitFor, within } from '@/test-helpers/test-utils';

afterEach(closePosts);

const box = (title: string) => screen.findByRole('checkbox', { name: `Select ${title}` });
const bar = () => within(screen.getByRole('toolbar', { name: 'Selection' }));
const ready = (...titles: string[]) => titles.map((title) => ({ id: title, title }));
const failed = (title: string, problem: object = {}) => ({
  id: title,
  title,
  state: 'failed' as const,
  problem: { ...aFailedPost().problem!, ...problem },
});
const outage = { text: 'DeviantArt was down', fix: 'retry', field: undefined, group: 'outage' };

describe('Ready', () => {
  it('says who else takes from it, and when next', async () => {
    openPosts('/posts/ready');
    expect(
      await screen.findByText(/take images from here\. Next: today 20:30\./)
    ).toHaveTextContent('Daily gallery and Friday for Tall');
    expect(screen.getByRole('link', { name: 'Look at them' })).toHaveAttribute(
      'href',
      '/review?set=unchecked'
    );
  });

  it('says that nothing goes out by itself when no automation is on', async () => {
    openPosts('/posts/ready', { posts: ready('A') });
    expect(
      await screen.findByText('Nothing here goes out until you schedule it.')
    ).toBeInTheDocument();
  });

  it('has only the next step when it is empty', async () => {
    openPosts('/posts/ready', { posts: [] });
    expect(await screen.findByText('No Ready images.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Order/ })).not.toBeInTheDocument();
  });

  it('selects all, also what is not loaded, and sends every id (C1)', async () => {
    const posts = ready(...Array.from({ length: 130 }, (_, index) => `N${index}`));
    const { user, writes, post } = openPosts('/posts/ready', { posts });
    await user.click(await box('N99'));
    await user.click(bar().getByRole('button', { name: 'Select all 130' }));
    expect(await screen.findByText('130 selected')).toBeInTheDocument();

    await user.click(bar().getByRole('button', { name: 'Tags' }));
    const window = within(screen.getByRole('dialog'));
    await user.type(
      within(window.getByRole('group', { name: 'Add' })).getByRole('textbox'),
      'moon'
    );
    await user.click(window.getByRole('button', { name: 'Remove night' }));
    await user.click(window.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes().map(({ url, body }) => [url, body.ids.length])).toEqual([
      ['/posts/edit', 100],
      ['/posts/edit', 30],
    ]);
    expect(post('N0').tags).toEqual(['fantasy', 'moon']);
    // They are often scheduled next
    expect(screen.getByText('130 selected')).toBeInTheDocument();
  });

  it('sets one description for the chosen ones, which stay chosen', async () => {
    const { user, writes, post } = openPosts('/posts/ready', { posts: ready('A', 'B') });
    await user.click(await box('A'));
    await user.click(await box('B'));
    await user.click(bar().getByRole('button', { name: /^More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Description' }));
    await user.type(await screen.findByRole('textbox', { name: 'Description' }), 'Fog');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(post('A').description).toBe('Fog'));
    expect(post('B').description).toBe('Fog');
    expect(writes()).toHaveLength(1);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('keeps exactly the refused posts selected, with the reason (H1)', async () => {
    const { user, data } = openPosts('/posts/ready', { posts: ready('A', 'B', 'C') });
    for (const title of ['A', 'B', 'C']) await user.click(await box(title));
    // Meanwhile an automation took it
    data.posts[1].state = 'sending';
    await user.click(bar().getByRole('button', { name: /^More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Reject' }));

    const reason = await screen.findByText(/Only from Review or Ready/);
    expect(reason.closest('li')).toHaveTextContent('B');
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(await box('B')).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Select A' })).not.toBeInTheDocument();
  });

  it('publishes only after a question that names the account, and says when it is live', async () => {
    const { user, writes, tick } = openPosts('/posts/ready', { posts: ready('A') });
    await user.click(await box('A'));
    await user.click(bar().getByRole('button', { name: /^More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Publish now' }));
    const question = within(await screen.findByRole('alertdialog'));
    expect(question.getByRole('heading')).toHaveTextContent('Publish A to mira now?');
    expect(writes()).toEqual([]);

    await user.click(question.getByRole('button', { name: 'Publish to mira' }));
    await waitFor(() => expect(writes()[0]).toMatchObject({ url: '/posts/publish' }));
    await tick();
    expect(await screen.findByText('A is live on DeviantArt')).toBeInTheDocument();
  });

  it('does not offer Publish now while posting is paused', async () => {
    const { user } = openPosts('/posts/ready', { scenario: 'paused' });
    await user.click((await screen.findAllByRole('checkbox'))[0]);
    await user.click(bar().getByRole('button', { name: /^More/ }));
    expect(await screen.findByRole('menuitem', { name: /Publish now/ })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByText(/take images from here\. Posting is paused/)).toBeInTheDocument();
  });

  it('drops posts from the selection that the filter hides (M3)', async () => {
    const posts = [...ready('A'), { id: 'P', title: 'P', privateCopy: true }];
    const { user } = openPosts('/posts/ready', { posts });
    await user.click(await box('A'));
    await user.click(screen.getByRole('button', { name: 'Private on DeviantArt' }));
    await waitFor(() =>
      expect(screen.queryByRole('checkbox', { name: 'Select A' })).not.toBeInTheDocument()
    );
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument();
    expect(screen.getByText('1 image')).toBeInTheDocument();
  });

  it('shows a new image by itself and leaves the selection alone', async () => {
    const { user, data, tick } = openPosts('/posts/ready', { posts: ready('A') });
    await user.click(await box('A'));
    data.posts.push(aPostDetail({ id: 'new', title: 'New', keptAt: inMinutes(0) }));
    await tick();
    expect(await box('New')).not.toBeChecked();
    expect(await box('A')).toBeChecked();
  });
});

describe('search', () => {
  it('looks in all states, and each result says its own', async () => {
    const posts = [
      { id: '1', title: 'Red lantern' },
      { id: '2', title: 'Blue', tags: ['Lantern'], state: 'trash' as const, trashUntil: inDays(7) },
      { id: '3', title: 'Other' },
    ];
    const { user } = openPosts('/posts/ready', { posts });
    await user.type(await screen.findByRole('searchbox'), 'lantern');
    vi.setSystemTime(Date.now() + 1000);
    expect(await screen.findByText(/In Trash, deleted for good on/)).toBeInTheDocument();
    expect(screen.getByText('Red lantern')).toBeInTheDocument();
    expect(screen.queryByText('Other')).not.toBeInTheDocument();

    // Only in Ready is the tab itself, with everything that can be done there
    await user.click(screen.getByRole('switch', { name: 'Only in Ready' }));
    expect(await box('Red lantern')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Blue')).not.toBeInTheDocument());
  });

  it('says where it looked when nothing matches', async () => {
    openPosts('/posts/ready?q=xyz', { posts: ready('A') });
    expect(await screen.findByText('No post matches "xyz".')).toBeInTheDocument();
    expect(screen.getByText(/in all states, also Trash/)).toBeInTheDocument();
  });
});

describe('Failed', () => {
  it('has one button for a whole outage, and keeps the rows until they are live', async () => {
    const posts = [failed('A', outage), failed('B', outage), failed('T')];
    const { user, writes, tick } = openPosts('/posts/failed', { posts });
    expect(await screen.findByRole('button', { name: 'Fix tags' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Retry all 2' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ url: '/posts/publish', body: { ids: ['B', 'A'] } });
    expect(await screen.findAllByText('Going out now')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'DeviantArt was down' })).toBeInTheDocument();

    await tick();
    expect(await screen.findByText('2 posts are out')).toBeInTheDocument();
    expect(screen.queryByText('Going out now')).not.toBeInTheDocument();
    expect(screen.getByText('T')).toBeInTheDocument();
  });

  it('says so when it fails again', async () => {
    const { user, post, tick } = openPosts('/posts/failed', { posts: [failed('A', outage)] });
    await user.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText('Going out now');
    Object.assign(post('A'), { state: 'failed', problem: failed('A').problem });
    await tick();
    expect(await screen.findByText('A failed: DeviantArt wants fewer tags')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Fix tags' })).toBeInTheDocument();
  });

  it('does not retry, schedule or move a post that may be live', async () => {
    const unsure = { text: 'It may already be live', fix: 'answer', field: undefined, group: 'x' };
    const { user } = openPosts('/posts/failed', {
      posts: [failed('A', unsure), failed('B', outage), failed('C', outage)],
    });
    expect(await screen.findByRole('button', { name: 'Check' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More for A' }));
    expect(screen.getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual([
      'Delete for good',
    ]);
    await user.click(screen.getByRole('menuitem'));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(/only original/);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    // Together with others it cannot be chosen, also not by Select all
    expect(screen.queryByRole('checkbox', { name: 'Select A' })).not.toBeInTheDocument();
    await user.click(await box('B'));
    await user.click(bar().getByRole('button', { name: 'Select all 2' }));
    expect(await screen.findByText('2 selected')).toBeInTheDocument();
  });

  it('moves one back to Ready and deletes another after a question', async () => {
    const posts = [failed('A', outage), failed('B', outage)];
    const { user, post, writes } = openPosts('/posts/failed', { posts });
    await user.click(await screen.findByRole('button', { name: 'More for A' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Back to Ready' }));
    await waitFor(() => expect(post('A').state).toBe('ready'));

    await user.click(await screen.findByRole('button', { name: 'More for B' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete for good' }));
    expect(writes()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Delete for good' }));
    await waitFor(() => expect(post('B')).toBeUndefined());
    expect(await screen.findByText('Nothing failed.')).toBeInTheDocument();
  });

  it('selects only what the search shows', async () => {
    const posts = [failed('Red A', outage), failed('Red B', outage), failed('Blue', outage)];
    const { user, writes } = openPosts('/posts/failed?q=red&only=1', { posts });
    await user.click(await box('Red A'));
    expect(screen.queryByText('Blue')).not.toBeInTheDocument();
    await user.click(bar().getByRole('button', { name: 'Select all 2' }));
    await user.click(bar().getByRole('button', { name: 'Back to Ready' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect([...writes()[0].body.ids].sort()).toEqual(['Red A', 'Red B']);
  });

  it('keeps the selection and says the reason when everything is refused', async () => {
    const posts = [failed('A', outage), failed('B', outage)];
    const { user, api } = openPosts('/posts/failed', { posts });
    await user.click(await box('A'));
    await user.click(await box('B'));
    api.world.scenario = 'failing';
    await user.click(bar().getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.getByText(/^(A, B|B, A)$/).closest('li')).toHaveTextContent(
        'Something went wrong on the server'
      )
    );
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('cannot retry while posting is paused, and says why', async () => {
    openPosts('/posts/failed', { scenario: 'paused' });
    expect(await screen.findByRole('button', { name: /^Retry all/ })).toBeDisabled();
    expect(screen.getByText('Posting is paused')).toBeInTheDocument();
  });

  it('offers the login first when that is the cause', async () => {
    const login = { text: 'Login ended', fix: 'reconnect', field: undefined, group: 'login' };
    const { data, tick } = openPosts('/posts/failed', { scenario: 'reconnect' });
    await screen.findByText('DeviantArt was down');
    data.posts.push(aPostDetail(failed('A', login)));
    await tick();
    expect(await screen.findByRole('button', { name: 'Reconnect DeviantArt' })).toBeInTheDocument();
  });
});

describe('Trash', () => {
  const posts = [
    { id: 'A', title: 'A', state: 'trash' as const, trashUntil: inDays(5) },
    { id: 'B', title: 'B', state: 'trash' as const, trashUntil: inDays(6) },
  ];
  it('says how long it stays and brings one back', async () => {
    const { user, writes } = openPosts('/posts/trash', { posts });
    expect(await screen.findByText(/Deleted for good in 5 days, Wed 6 Jan/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore A' }));
    await waitFor(() => expect(screen.queryByText('A')).not.toBeInTheDocument());
    expect(writes()).toMatchObject([{ url: '/posts/restore', body: { ids: ['A'] } }]);
    expect(screen.getByText('A restored')).toBeInTheDocument();
  });
});

describe('Published', () => {
  it('is cut into days of the server, and what is in Sales cannot be chosen', async () => {
    const out = (id: string, hours: number, changes = {}) => ({
      id,
      title: id,
      state: 'published' as const,
      publishedAt: inMinutes(-hours * 60, FIXTURE_NOW),
      url: `https://www.deviantart.com/mira/art/${id}`,
      ...changes,
    });
    openPosts('/posts/published', {
      // 17 hours ago it was 01:00 in Jakarta, and still the day before in UTC
      posts: [out('A', 17), out('B', 19, { inSales: 'listed' })],
    });
    const headings = await screen.findAllByRole('heading', { level: 2 });
    expect(headings.map(({ textContent }) => textContent)).toEqual(['Today', 'Yesterday']);
    expect(screen.getByText('01:00')).toBeInTheDocument();
    expect(screen.getByText('For sale')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'A on DeviantArt' })).toHaveAttribute(
      'href',
      'https://www.deviantart.com/mira/art/A'
    );
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });
});
