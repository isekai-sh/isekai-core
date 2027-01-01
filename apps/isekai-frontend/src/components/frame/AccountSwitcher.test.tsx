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
import { act, fireEvent, render, screen, waitFor, within } from '@/test-helpers/test-utils';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { leaveTo } from '@/lib/account-address';
import { accountColor } from '@/lib/account-color';
import { useSessionStore } from '@/stores/session';
import { AccountSwitcher } from './AccountSwitcher';

vi.mock('@/lib/account-address', async () => ({
  ...(await vi.importActual('@/lib/account-address')),
  leaveTo: vi.fn(),
}));

let test: ReturnType<typeof signInToFakeApi>;
async function openMenu(pathname = '/review') {
  window.history.replaceState(null, '', pathname);
  render(<AccountSwitcher />);
  await userEvent.click(screen.getByRole('button', { name: 'Account mira' }));
  return screen.findByRole('menu');
}
const entry = (name: RegExp) => screen.getByRole('menuitem', { name });

beforeEach(() => {
  vi.mocked(leaveTo).mockClear();
  test = signInToFakeApi();
});
afterEach(() => vi.unstubAllGlobals());

describe('the account menu', () => {
  it('shows the name and the first letter while there is no picture', () => {
    test.data.account.picture = null;
    render(<AccountSwitcher />);
    const button = screen.getByRole('button', { name: 'Account mira' });
    expect(within(button).getByText('mira')).toBeInTheDocument();
    expect(within(button).getByText('M')).toBeInTheDocument();
  });

  it('shows the first letter if the picture does not load', () => {
    useSessionStore.setState({
      account: { ...test.data.account, picture: 'https://pictures.test/gone.png' },
    });
    const { container } = render(<AccountSwitcher />);
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByText('M')).toBeInTheDocument();
  });

  it('marks the open account, and links to Settings', async () => {
    await openMenu();
    expect(entry(/^mira/)).toHaveAttribute('aria-current', 'true');
    expect(entry(/^kenji/)).not.toHaveAttribute('aria-current');
    expect(entry(/^Settings/)).toHaveAttribute('href', '/settings/accounts');
  });

  it('asks again what waits in each account', async () => {
    const posts = test.data.posts;
    const review = posts.filter(({ state }) => state === 'review').length;
    posts.push(
      ...Array.from({ length: 1_180 - review }, (_, index) => ({
        ...posts.find(({ state }) => state === 'review')!,
        id: `more-${index}`,
      }))
    );
    test.api.world.accounts[1].account.needsReconnect = true;
    await openMenu();
    await waitFor(() => expect(entry(/^mira/)).toHaveTextContent('1,180 to review'));
    expect(entry(/^kenji/)).toHaveTextContent('Reconnect needed');
  });

  it.each([
    ['/review', '/@kenji/review'],
    ['/posts/coming', '/@kenji/posts/coming'],
    ['/automations/history', '/@kenji/automations/history'],
    ['/settings/connections', '/@kenji/settings/connections'],
    // Things of mira, and pages that kenji may not see
    ['/post/mira-1', '/@kenji/'],
    ['/automations/mira-a1', '/@kenji/'],
    ['/automations/new', '/@kenji/'],
    ['/folders/mira-f1', '/@kenji/'],
    ['/settings/people', '/@kenji/'],
    ['/', '/@kenji/'],
  ])('on %s opens %s of the other account', async (pathname, address) => {
    await openMenu(pathname);
    expect(entry(/^kenji/)).toHaveAttribute('href', address);
  });

  it('adds an account through DeviantArt', async () => {
    await openMenu();
    await userEvent.click(entry(/^Add another account/));
    await waitFor(() =>
      expect(test.sent.find(({ url }) => url === '/auth/start')).toMatchObject({
        body: { intent: 'add', returnTo: '/@mira/' },
      })
    );
  });

  it('signs out of one account or of all', async () => {
    await openMenu();
    await userEvent.click(entry(/^Sign out of all/));
    await waitFor(() =>
      expect(test.sent.find(({ url }) => url === '/auth/sign-out')).toMatchObject({
        body: { all: true },
      })
    );
    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith('/'));
  });

  it('stays on the page when another account is signed out', async () => {
    await act(() => useSessionStore.getState().signOut({ accountId: 'account-kenji' }));
    expect(useSessionStore.getState().accounts.map(({ username }) => username)).toEqual(['mira']);
    expect(leaveTo).not.toHaveBeenCalled();
  });
});

describe('the colour of an account', () => {
  const accounts = Array.from({ length: 10 }, (_, index) => ({ id: `id-${index}` }));

  it('is its own among the first 8 accounts, and stays when more are added', () => {
    const colors = accounts.slice(0, 8).map(({ id }) => accountColor(id, accounts));
    expect(new Set(colors).size).toBe(8);
    expect(accountColor('id-0', accounts.slice(0, 1))).toBe(colors[0]);
    expect(accountColor('id-3', accounts.slice(0, 4))).toBe(colors[3]);
    expect(accountColor('id-9', accounts)).toMatch(/^hsl/);
  });
});
