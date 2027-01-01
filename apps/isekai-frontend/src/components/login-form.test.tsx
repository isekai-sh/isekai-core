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
import { render, screen } from '@/test-helpers/test-utils';
import { useAuthStore } from '@/stores/auth';
import { LoginForm } from './login-form';

vi.mock('@/lib/api', () => ({
  auth: { getMe: () => new Promise(() => {}), getDeviantArtAuthUrl: () => '/login' },
}));

const open = (error: string) => {
  window.history.replaceState(null, '', `/login?error=${error}`);
  render(<LoginForm />);
};

describe('LoginForm (FL15)', () => {
  afterEach(() => useAuthStore.setState({ isAuthenticated: false }));

  it.each([
    ['wrong_account', /another account/],
    ['invalid_state', /took too long/],
    ['access_denied', /did not give Isekai access/],
    ['session_expired', /where you left off/],
  ])('explains %s', (error, explanation) => {
    open(error);
    expect(screen.getByText(explanation)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(error))).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to Isekai' })).not.toBeInTheDocument();
  });

  it('offers a way back after a reconnect with another account', () => {
    useAuthStore.setState({ isAuthenticated: true });
    open('wrong_account');
    expect(screen.getByRole('link', { name: 'Back to Isekai' })).toBeInTheDocument();
  });
});
