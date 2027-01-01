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

import { afterEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import AccountsPage from './AccountsPage';

afterEach(() => vi.unstubAllGlobals());

it('lists the signed-in accounts with their state, and reconnects the one that needs it', async () => {
  const { sent } = signInToFakeApi('reconnect');
  render(<AccountsPage />);

  expect(screen.getByText(/nothing posts until then/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sign out of kenji' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute(
    'href',
    '/@kenji/settings/accounts'
  );

  await userEvent.click(screen.getByRole('button', { name: 'Reconnect mira' }));
  await waitFor(() =>
    expect(sent.find(({ url }) => url === '/auth/start')?.body).toEqual({
      intent: 'reconnect',
      accountId: 'account-mira',
      returnTo: '/@mira/settings/accounts',
    })
  );
});
