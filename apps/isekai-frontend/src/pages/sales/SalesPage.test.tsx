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
import { aPublishedPost, aSale } from '@/fixtures/rows';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { renderAt } from '@/test-helpers/outage';
import { screen, waitFor, within } from '@/test-helpers/test-utils';
import SalesPage from './SalesPage';

const notify = vi.hoisted(() => vi.fn());
vi.mock('@/components/shared/notify', () => ({ notify }));

/** As if the end of the list were always in view */
class InView {
  constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    this.seen([{ isIntersecting: true }]);
  }
  disconnect() {}
}

const sale = (index: number, changes = {}) =>
  aSale({
    id: `sale-${index}`,
    post: aPublishedPost({ id: `post-${index}`, title: `Post ${index}`, inSales: 'waiting' }),
    ...changes,
  });

const open = (address = '/sales') => {
  renderAt(address, '/sales', <SalesPage />);
  return userEvent.setup();
};

let fake: ReturnType<typeof signInToFakeApi>;
const writes = () => fake.sent.filter(({ method }) => method !== 'GET');

beforeEach(() => {
  fake = signInToFakeApi();
});
afterEach(() => vi.unstubAllGlobals());

describe('Sales', () => {
  it('reaches every one of 120 rows and counts all of them (H7, M11)', async () => {
    vi.stubGlobal('IntersectionObserver', InView);
    fake.data.sales = Array.from({ length: 120 }, (_, index) => sale(index));
    open();

    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(120));
    expect(screen.getByRole('link', { name: 'Waiting 120' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(screen.getByRole('link', { name: 'Failed 0' })).toBeInTheDocument();
  });

  it('shows why a sale failed and tries all of them again', async () => {
    fake.data.sales = [sale(1, { state: 'failed', problem: 'No price field. Tried 3 times.' })];
    const user = open('/sales?state=failed');

    expect(await screen.findByText('No price field. Tried 3 times.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry all 1' }));

    expect(await screen.findByText('Nothing failed.')).toBeInTheDocument();
    expect(writes()).toMatchObject([{ method: 'POST', url: '/sales/retry-failed' }]);
    expect(screen.getByRole('link', { name: 'Waiting 1' })).toBeInTheDocument();
  });

  it('changes one price', async () => {
    fake.data.sales = [sale(1)];
    const user = open();

    await user.click(await screen.findByRole('button', { name: 'Change price: Post 1' }));
    const dialog = within(screen.getByRole('dialog'));
    const field = dialog.getByRole('textbox', { name: 'Price' });
    await user.clear(field);
    expect(dialog.getByRole('button', { name: 'Save price' })).toBeDisabled();
    await user.type(field, '40');
    await user.click(dialog.getByRole('button', { name: 'Save price' }));

    await waitFor(() => expect(screen.getByText('$40.00')).toBeInTheDocument());
    expect(writes()).toMatchObject([{ url: '/sales/sale-1', body: { priceCents: 4000 } }]);
  });

  it('asks before removing', async () => {
    fake.data.sales = [sale(1)];
    const user = open();

    await user.click(await screen.findByRole('button', { name: 'Remove: Post 1' }));
    expect(writes()).toEqual([]);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' })
    );

    expect(await screen.findByText('Nothing is for sale.')).toBeInTheDocument();
  });

  it('offers nothing for a post that is being listed', async () => {
    fake.data.sales = [sale(1, { state: 'listing' })];
    open();

    expect(await screen.findByText(/Listing now/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove|Change price/ })).not.toBeInTheDocument();
  });

  it('says when the browser helper is not there', async () => {
    const real = fake.api.handle;
    fake.api.handle = (request) => {
      const answer = real(request);
      if (request.url.startsWith('/sales')) {
        (answer.body as any).helper = { state: 'never', lastSeenAt: null };
      }
      return answer;
    };
    open();

    expect(await screen.findByText(/No browser helper has connected yet/)).toBeInTheDocument();
  });

  it('opens the saved prices from the address', async () => {
    open('/sales?prices=1');
    const dialog = await screen.findByRole('dialog', { name: 'Saved prices' });
    expect(await within(dialog).findByText('Standard')).toBeInTheDocument();
  });

  it('refreshes by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fake.data.sales = [sale(1)];
    open();
    await screen.findByText('Post 1');

    fake.data.sales[0] = sale(1, { state: 'listing' });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await screen.findByText(/Listing now/)).toBeInTheDocument();
    vi.useRealTimers();
  });
});
