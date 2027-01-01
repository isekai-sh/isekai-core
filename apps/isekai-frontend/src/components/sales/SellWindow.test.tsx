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
import { aPublishedPost } from '@/fixtures/rows';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { SellWindow } from './SellWindow';

const notify = vi.hoisted(() => vi.fn());
vi.mock('@/components/shared/notify', () => ({ notify }));

let fake: ReturnType<typeof signInToFakeApi>;
const sales = () => fake.sent.filter(({ method, url }) => method === 'POST' && url === '/sales');

const posts = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const post = aPublishedPost({ id: `sell-${index}`, title: `Post ${index}` });
    fake.data.posts.push({ ...fake.data.posts[0], ...post, state: 'published', inSales: null });
    return post;
  });

function open(chosen = posts(2)) {
  const onClose = vi.fn();
  render(<SellWindow posts={chosen} onClose={onClose} />);
  return { onClose, user: userEvent.setup() };
}

beforeEach(() => {
  fake = signInToFakeApi();
});
afterEach(() => vi.unstubAllGlobals());

describe('Put up for sale', () => {
  it('adds 120 posts in one action with a true count (H12)', async () => {
    const { user, onClose } = open(posts(120));

    // The saved price that is marked to be first is chosen
    await user.click(await screen.findByRole('button', { name: 'Put 120 up for sale' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sales().map(({ body }) => body.postIds.length)).toEqual([100, 20]);
    expect(sales()[0].body.savedPriceId).toBe('mira-p1');
    expect(notify).toHaveBeenCalledWith('120 posts waiting to be listed.', expect.anything());
  });

  it('takes a typed price and saves it under a name', async () => {
    const { user, onClose } = open();

    await screen.findByRole('button', { name: /Standard/ });
    const field = screen.getByRole('textbox', { name: 'Price' });
    await user.clear(field);
    await user.type(field, '12,50');
    await user.type(screen.getByLabelText('Save this price as (optional)'), 'Small');
    await user.click(screen.getByRole('button', { name: 'Put 2 up for sale' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sales()[0].body).toMatchObject({ priceCents: 1250, saveAs: 'Small' });
  });

  it('says why it cannot be sent without a price, and that the helper is there', async () => {
    fake.data.prices = [];
    open();

    expect(await screen.findByText(/browser helper is connected/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Put 2 up for sale' })).toBeDisabled();
    expect(screen.getByText('Enter a price.')).toBeInTheDocument();
  });

  it('leaves out what is already in Sales and says so', async () => {
    const chosen = posts(2);
    const { user } = open([...chosen, aPublishedPost({ id: 'old', inSales: 'listed' })]);

    expect(screen.getByText(/1 is already in Sales and left out/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Put 2 up for sale' }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        '2 posts waiting to be listed. 1 was already in Sales.',
        expect.anything()
      )
    );
  });

  it('stays open after a failure and sends only the rest again', async () => {
    const chosen = posts(120);
    const real = fake.api.handle;
    let calls = 0;
    fake.api.handle = (request) =>
      request.method === 'POST' && ++calls === 2
        ? { status: 500, body: { message: 'The server stumbled' }, delayMs: 0 }
        : real(request);
    const { user, onClose } = open(chosen);

    await user.click(await screen.findByRole('button', { name: 'Put 120 up for sale' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '100 posts added, then it stopped. The server stumbled'
    );
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Put 20 up for sale' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sales().map(({ body }) => body.postIds.length)).toEqual([100, 20, 20]);
    expect(notify).toHaveBeenCalledWith('120 posts waiting to be listed.', expect.anything());
  });
});
