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
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/shared/PageHeader';
import type { Scenario } from '@/fixtures/world';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { useSessionStore } from '@/stores/session';
import { Frame } from './Frame';

let original: typeof window.matchMedia;
const setWidth = (isWide: boolean) => {
  window.matchMedia = (query) => ({ ...original(query), matches: isWide });
};
const scrollTo = (top: number) => {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: top });
  window.dispatchEvent(new Event('scroll'));
};

beforeEach(() => {
  original = window.matchMedia;
  setWidth(true);
  window.scrollTo = vi.fn(((_left: number, top: number) => scrollTo(top)) as never);
});
afterEach(() => {
  window.matchMedia = original;
  scrollTo(0);
  vi.unstubAllGlobals();
});

function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Back</button>;
}

function open(scenario?: Scenario) {
  const fake = signInToFakeApi(scenario);
  const page = (title: string) => (
    <>
      <PageHeader title={title} />
      <Link to="/posts">To posts</Link>
      <Link to="?post=1">Open a post</Link>
      <BackButton />
    </>
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Routes>
          <Route element={<Frame />}>
            <Route path="/" element={page('Home')} />
            <Route path="/posts" element={page('Posts')} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { ...fake, user: userEvent.setup() };
}
const menu = () => screen.getByRole('navigation', { name: 'Main' });

describe('the frame', () => {
  it.each([
    ['a wide', true],
    ['a narrow', false],
  ])('on %s screen says what waits and what failed', async (_, isWide) => {
    setWidth(isWide);
    open();
    expect(
      await within(menu()).findByRole('link', { name: 'Review , 180 to review' })
    ).toHaveTextContent('180');
    expect(within(menu()).getByRole('link', { name: 'Posts , 5 failed' })).toHaveTextContent('5');
    expect(
      within(menu()).getByRole('link', { name: 'Automations , 1 cannot post' })
    ).toBeInTheDocument();
    expect(within(menu()).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('on a phone has the other pages and the time zone in the account menu', async () => {
    setWidth(false);
    const { user } = open();
    expect(screen.queryByRole('link', { name: 'Sales' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Account/ }));
    for (const name of ['Sales', 'Folders', 'Generate', 'Settings']) {
      expect(await screen.findByRole('menuitem', { name })).toBeInTheDocument();
    }
    expect(screen.getByText('Server time: GMT+7')).toBeInTheDocument();
  });

  it('has a menu that can be only icons, which stays so', async () => {
    const { user } = open();
    expect(screen.getByText('Server time: GMT+7')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show only icons' }));
    // The names are still there for a screen reader, and as a hint
    expect(within(menu()).getByRole('link', { name: 'Home' })).toHaveAttribute('title', 'Home');
    expect(localStorage.getItem('isekai:menu-is-small')).toBe('1');
    await user.keyboard('[[');
    expect(screen.getByRole('button', { name: 'Show only icons' })).toBeInTheDocument();
    expect(localStorage.getItem('isekai:menu-is-small')).toBe('0');
  });

  it('can be used with the keyboard, and its menu skipped', async () => {
    const { user } = open();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Skip the menu' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: /^Account/ })).toHaveFocus();
    await user.tab();
    expect(within(menu()).getByRole('link', { name: 'Home' })).toHaveFocus();

    await user.click(screen.getByRole('link', { name: 'Skip the menu' }));
    expect(screen.getByRole('main')).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('link', { name: 'To posts' })).toHaveFocus();
  });

  it('shows one banner: a lost connection before the pause', async () => {
    open('paused');
    expect(await screen.findByText(/^Posting is paused until/)).toBeInTheDocument();
    const { account } = useSessionStore.getState();
    act(() => useSessionStore.setState({ account: { ...account!, needsReconnect: true } }));
    expect(screen.getByText('DeviantArt needs to be reconnected')).toBeInTheDocument();
    expect(screen.queryByText(/^Posting is paused/)).not.toBeInTheDocument();
  });

  it('says on every page that the server does not answer, until it does', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    expect(await within(menu()).findByText('180')).toBeInTheDocument();
    const answer = fetch;
    vi.stubGlobal(
      'fetch',
      async () => new Response('', { status: 502, headers: { 'Retry-After': '10' } })
    );
    // With the other tries of the query
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(await screen.findByText('Isekai is not answering.')).toBeInTheDocument();

    vi.stubGlobal('fetch', answer);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(screen.queryByText('Isekai is not answering.')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('starts a page at the top, and Back where it was left', async () => {
    const { user } = open();
    scrollTo(900);
    await user.click(screen.getByRole('link', { name: 'Open a post' }));
    expect(window.scrollY).toBe(900);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('link', { name: 'To posts' }));
    expect(await screen.findByRole('heading', { name: 'Posts' })).toBeInTheDocument();
    expect(window.scrollY).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    expect(window.scrollY).toBe(900);
  });
});
