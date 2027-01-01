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
import { useQuery } from '@tanstack/react-query';
import { aPostDetail } from '@/fixtures/rows';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { render, screen, waitFor, within } from '@/test-helpers/test-utils';
import { MayBeLiveDialog } from './MayBeLiveDialog';

const LINK = 'https://www.deviantart.com/mira/art/Title-1';

describe('a post that may already be live', () => {
  let fake: ReturnType<typeof signInToFakeApi>;
  const onClose = vi.fn();
  beforeEach(() => {
    onClose.mockClear();
    fake = signInToFakeApi('empty');
  });
  afterEach(() => vi.unstubAllGlobals());

  const Open = () => {
    const { data } = useQuery({ queryKey: postKeys.detail('p'), queryFn: () => posts.get('p') });
    return data ? <MayBeLiveDialog post={data} onClose={onClose} /> : null;
  };
  const open = async (states: ('unknown' | 'published')[] = ['unknown']) => {
    const post = aPostDetail({ id: 'p', state: 'failed' });
    post.problem = { text: '?', fix: 'answer', group: 'x', at: post.addedAt };
    post.fileList = states.map((state, index) => ({
      ...post.fileList[0],
      id: `f${index + 1}`,
      name: `${index + 1}.png`,
      state,
    }));
    fake.data.posts.push(post);
    render(<Open />);
    await screen.findByRole('dialog');
    return { user: userEvent.setup(), post };
  };
  const form = (name: string) => within(screen.getByRole('form', { name }));
  const link = (name: string) => form(name).getByLabelText('Its link on DeviantArt');
  const answers = () => fake.sent.filter(({ method }) => method === 'POST');

  it('links to the gallery and is saved with its link', async () => {
    const { user, post } = await open();
    expect(screen.getByRole('link', { name: 'Open the gallery of mira' })).toHaveAttribute(
      'href',
      'https://www.deviantart.com/mira/gallery/all'
    );

    await user.type(link('1.png'), LINK);
    await user.click(screen.getByRole('button', { name: 'It is live' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(answers()[0]).toMatchObject({
      url: '/deviations/p/confirm-live',
      body: { url: LINK, fileId: 'f1' },
    });
    expect(post.state).toBe('published');
  });

  it('is published again only after a warning about a duplicate', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Publish again' }));
    const warning = screen.getByRole('alertdialog');
    expect(warning).toHaveTextContent('creates a duplicate');
    expect(answers()).toEqual([]);

    await user.click(within(warning).getByRole('button', { name: 'Publish again' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(answers()[0]).toMatchObject({
      url: '/deviations/p/publish-again',
      body: { fileId: 'f1' },
    });
  });

  it('asks about each uncertain image and stays open until all are answered', async () => {
    const { user } = await open(['published', 'unknown', 'unknown']);
    expect(screen.queryByRole('form', { name: '1.png' })).not.toBeInTheDocument();
    expect(screen.getByText(/2 images have no answer/)).toBeInTheDocument();

    await user.type(link('2.png'), LINK);
    await user.click(form('2.png').getByRole('button', { name: 'It is live' }));
    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '2.png' })).not.toBeInTheDocument()
    );
    expect(onClose).not.toHaveBeenCalled();

    await user.type(link('3.png'), LINK);
    await user.click(form('3.png').getByRole('button', { name: 'It is live' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows a wrong link next to the image it is for, and keeps it', async () => {
    const { user } = await open(['unknown', 'unknown']);
    await user.type(link('2.png'), 'nonsense');
    await user.click(form('2.png').getByRole('button', { name: 'It is live' }));

    expect(await form('2.png').findByRole('alert')).toHaveTextContent('Enter the link of a post');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(link('2.png')).toHaveValue('nonsense');
  });
});
