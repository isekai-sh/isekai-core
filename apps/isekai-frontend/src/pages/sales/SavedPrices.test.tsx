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
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { SavedPrices } from './SavedPrices';

let fake: ReturnType<typeof signInToFakeApi>;
const writes = () => fake.sent.filter(({ method }) => method !== 'GET');

async function open(prices: object[]) {
  fake.data.prices = prices as typeof fake.data.prices;
  render(<SavedPrices onClose={() => {}} />);
  await screen.findByRole('button', { name: 'New price' });
  return userEvent.setup();
}
const price = (changes = {}) => ({
  id: 'p1',
  name: 'Standard',
  price: 5000,
  currency: 'USD',
  isDefault: false,
  ...changes,
});

beforeEach(() => {
  fake = signInToFakeApi();
});
afterEach(() => vi.unstubAllGlobals());

describe('saved prices', () => {
  it('lists one price and a range', async () => {
    await open([
      price({ isDefault: true }),
      price({ id: 'p2', name: 'Wide', price: 0, minPrice: 3000, maxPrice: 10000 }),
    ]);

    expect(screen.getByText('$50.00')).toBeInTheDocument();
    expect(screen.getByText('$30.00 to $100.00, picked at random')).toBeInTheDocument();
    expect(screen.getByText('Used first')).toBeInTheDocument();
  });

  it('saves a new price as typed', async () => {
    const user = await open([]);

    await user.click(screen.getByRole('button', { name: 'New price' }));
    expect(screen.getByText('Give it a name.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), 'Small');
    const field = screen.getByRole('textbox', { name: 'Price' });
    await user.type(field, '25');
    expect(field).toHaveValue('25');
    await user.tab();
    expect(field).toHaveValue('25.00');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('$25.00')).toBeInTheDocument();
    expect(writes()[0].body).toMatchObject({ name: 'Small', price: 2500, minPrice: null });
  });

  it('drops the range when a range price becomes one price (H8)', async () => {
    const user = await open([price({ price: 0, minPrice: 3000, maxPrice: 10000 })]);

    await user.click(screen.getByRole('button', { name: 'Edit Standard' }));
    await user.click(screen.getByRole('radio', { name: 'One price' }));
    await user.type(screen.getByRole('textbox', { name: 'Price' }), '50');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({ price: 5000, minPrice: null, maxPrice: null });
  });

  it('asks before deleting', async () => {
    const user = await open([price()]);

    await user.click(screen.getByRole('button', { name: 'Delete Standard' }));
    expect(writes()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('No saved prices yet.')).toBeInTheDocument();
  });
});
