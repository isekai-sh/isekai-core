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
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { signInToFakeApi, type SentRequest } from '@/test-helpers/fake-api';
import { useSessionStore } from '@/stores/session';
import { LoginForm } from './login-form';

let sent: SentRequest[];
const open = (query = '') => {
  window.history.replaceState(null, '', `/login${query}`);
  render(<LoginForm />);
};

beforeEach(() => {
  ({ sent } = signInToFakeApi());
  useSessionStore.setState({ status: 'signed_out', accounts: [], account: null });
});
afterEach(() => vi.unstubAllGlobals());

describe('the login', () => {
  it('says what Isekai does, and that nothing is published by itself', () => {
    open();
    expect(screen.getByText(/Nothing is published unless/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to Isekai' })).not.toBeInTheDocument();
  });

  // FL15
  it.each([
    ['access_denied', /needs your permission/],
    ['account_limit_reached', /as many DeviantArt accounts as it allows/],
    ['invalid_state', /took too long/],
    ['missing_code', /was incomplete/],
    ['oauth_failed', /could not be reached or refused/],
    ['session_ended', /signed out in another tab/],
    ['session_expired', /where you left off/],
    ['team_invites_disabled', /Ask an admin of this server to let you in/],
    ['too_many_accounts', /Sign out of one of them/],
    ['<script>', /could not be reached or refused/],
  ])('explains %s', (error, explanation) => {
    open(`?error=${encodeURIComponent(error)}`);
    expect(screen.getByRole('alert')).toHaveTextContent(explanation);
    expect(screen.queryByText(new RegExp(error))).not.toBeInTheDocument();
  });

  it.each([
    ['?returnTo=%2F%40mira%2Fsales%3Fprices%3D1', '/@mira/sales?prices=1'],
    ['?returnTo=https%3A%2F%2Fevil.test', '/'],
    ['', '/'],
  ])('with %s goes on to %s', async (query, returnTo) => {
    open(query);
    await userEvent.click(screen.getByRole('button', { name: 'Continue with DeviantArt' }));
    // The page also loads its settings, before or after this
    await waitFor(() =>
      expect(sent.find(({ url }) => url === '/auth/start')).toMatchObject({
        body: { intent: 'sign_in', returnTo },
      })
    );
  });

  it('says so if the login cannot start, and lets you try again', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"message":"Restarting"}', { status: 503 }));
    open();
    const button = screen.getByRole('button', { name: 'Continue with DeviantArt' });
    await userEvent.click(button);
    expect(await screen.findByRole('button', { name: 'Continue with DeviantArt' })).toBeEnabled();
  });

  it('offers a way back to somebody who is signed in', () => {
    useSessionStore.setState({ accounts: [signInToFakeApi().data.account] });
    open();
    expect(screen.getByRole('link', { name: 'Back to Isekai' })).toBeInTheDocument();
  });
});
