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
import { render, screen } from '@/test-helpers/test-utils';
import { signInToFakeApi, type SentRequest } from '@/test-helpers/fake-api';
import { leaveTo } from '@/lib/account-address';
import { Callback } from './Callback';

vi.mock('@/lib/account-address', async () => ({
  ...(await vi.importActual('@/lib/account-address')),
  leaveTo: vi.fn(),
}));

let sent: SentRequest[];
const open = (params: Record<string, string>) => {
  window.history.replaceState(null, '', `/callback?${new URLSearchParams(params)}`);
  render(<Callback />);
};

beforeEach(() => {
  vi.mocked(leaveTo).mockClear();
  ({ sent } = signInToFakeApi());
});
afterEach(() => vi.unstubAllGlobals());

describe('the end of a login that did not work', () => {
  it.each([{}, { intent: 'sign_in' }, { intent: 'reconnect' }])(
    'is explained by the login if that is where it started: %o',
    (start: Record<string, string>) => {
      open({ error: 'access_denied', returnTo: '/@mira/sales', ...start });
      const address = new URL(vi.mocked(leaveTo).mock.calls[0][0], 'http://isekai.test');
      expect(address.pathname).toBe('/login');
      expect(address.searchParams.get('error')).toBe('access_denied');
      expect(address.searchParams.get('returnTo')).toBe('/@mira/sales');
    }
  );

  it('opens the app without an error', () => {
    open({});
    expect(leaveTo).toHaveBeenCalledWith('/');
  });

  it('names the account that is already here, and leads to DeviantArt and back', async () => {
    open({ error: 'already_added', intent: 'add', name: 'mira', returnTo: '/@mira/review' });
    expect(
      screen.getByText('DeviantArt is still signed in as mira. Switch there first, then add again.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open DeviantArt to switch' })).toHaveAttribute(
      'href',
      'https://www.deviantart.com'
    );
    expect(screen.getByRole('link', { name: 'Back to Isekai' })).toHaveAttribute(
      'href',
      '/@mira/review'
    );
    await userEvent.click(screen.getByRole('button', { name: 'I switched, try again' }));
    expect(sent).toContainEqual(
      expect.objectContaining({
        url: '/auth/start',
        body: { intent: 'add', returnTo: '/@mira/review' },
      })
    );
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('tries the same account again after a reconnect with another one', async () => {
    open({
      error: 'wrong_account',
      intent: 'reconnect',
      accountId: 'account-mira',
      name: 'kenji',
      returnTo: '/@mira/',
    });
    expect(screen.getByText(/signed in as kenji, so nothing changed/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'I switched, try again' }));
    expect(sent.at(-1)!.body).toEqual({
      intent: 'reconnect',
      accountId: 'account-mira',
      returnTo: '/@mira/',
    });
  });

  it.each(['https://evil.test/', '//evil.test/', '/\\evil.test', 'javascript:alert(1)'])(
    'never leads to %s',
    (returnTo) => {
      open({ error: 'access_denied', intent: 'add', returnTo });
      expect(screen.getByRole('link', { name: 'Back to Isekai' })).toHaveAttribute('href', '/');
    }
  );
});
