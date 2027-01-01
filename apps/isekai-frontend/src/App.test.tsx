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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { createFakeApi, type FakeAnswer, type FakeApi } from '@/fixtures/fake/server';

// The whole app with its real stores, API client and query client. Only the network is replaced.

// Every test loads the app anew
vi.setConfig({ testTimeout: 30_000 });

const leaveTo = vi.fn();

let fake: FakeApi;
/** Instead of the fake API, by the start of the address */
let answers: Record<string, () => Omit<FakeAnswer, 'delayMs'>>;
const fetchMock = vi.fn(async (address: string, init: RequestInit = {}) => {
  const url = address.replace(/^\/api/, '');
  const special = Object.keys(answers).find((start) => url.startsWith(start));
  const { status, body } = special
    ? answers[special]()
    : fake.handle({
        method: init.method ?? 'GET',
        url,
        headers: init.headers as Record<string, string>,
        body: init.body && JSON.parse(init.body as string),
      });
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    // Keeps the client from trying again, so the tests do not have to wait
    headers: { 'Content-Type': 'application/json', 'Retry-After': '10' },
  });
});
const requests = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => url.includes(path)).length;

const unauthorized = () => ({ status: 401, body: { message: 'Please sign in' } });
const outage = () => ({ status: 503, body: { message: 'Isekai is restarting' } });

async function open(address: string) {
  window.history.replaceState(null, '', address);
  vi.resetModules();
  // jsdom cannot load another page
  vi.doMock('@/lib/account-address', async () => ({
    ...(await vi.importActual('@/lib/account-address')),
    leaveTo,
  }));
  // First and alone: modules that load it at the same time could get the real one
  const { accountInAddress, basenameOf } = await import('./lib/account-address');
  const { default: App } = await import('./App');
  const { createQueryClient } = await import('./lib/query-client');
  // As in main.tsx
  render(
    <QueryClientProvider client={createQueryClient()}>
      <BrowserRouter basename={basenameOf(accountInAddress())}>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  );
  return userEvent.setup();
}
const address = () => window.location.pathname + window.location.search;
const postsPage = () => screen.findByRole('heading', { name: 'Posts' });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  fetchMock.mockClear();
  leaveTo.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  fake = createFakeApi('full');
  answers = {};
});
afterEach(() => vi.unstubAllGlobals());

describe('addresses', () => {
  it.each([
    ['/@mira/', '/@mira/', 'Home'],
    ['/@mira/dashboard', '/@mira', 'Home'],
    ['/@mira/review', '/@mira/review', 'Review'],
    ['/@mira/draft', '/@mira/posts/ready', 'Posts'],
    ['/@mira/schedule', '/@mira/posts/ready', 'Posts'],
    ['/@mira/scheduled', '/@mira/posts/coming', 'Posts'],
    ['/@mira/queue', '/@mira/posts/coming', 'Posts'],
    ['/@mira/published', '/@mira/posts/published', 'Posts'],
    ['/@mira/history', '/@mira/posts/published', 'Posts'],
    ['/@mira/activity', '/@mira/posts/published', 'Posts'],
    ['/@mira/failed', '/@mira/posts/failed', 'Posts'],
    ['/@mira/posts', '/@mira/posts/ready', 'Posts'],
    ['/@mira/posts?q=ember', '/@mira/posts?q=ember', 'Posts'],
    ['/@mira/posts/trash', '/@mira/posts/trash', 'Posts'],
    ['/@mira/automation', '/@mira/automations', 'Automations'],
    ['/@mira/automation/a1', '/@mira/automations/a1', 'Automation'],
    ['/@mira/automations/new', '/@mira/automations/new', 'Automation'],
    ['/@mira/subscription-queue', '/@mira/automations/history', 'History'],
    ['/@mira/exclusives-queue', '/@mira/sales', 'Sales'],
    ['/@mira/sale-queue', '/@mira/sales', 'Sales'],
    ['/@mira/galleries', '/@mira/folders', null],
    ['/@mira/galleries/mira-f2', '/@mira/folders/mira-f2', null],
    ['/@mira/generation', '/@mira/generate', null],
    ['/@mira/requests', '/@mira/requests', 'Requests'],
    ['/@mira/settings', '/@mira/settings/accounts', 'Settings'],
    ['/@mira/settings?tab=team', '/@mira/settings/people', 'Settings'],
    ['/@mira/settings?tab=instance', '/@mira/settings/server', 'Settings'],
    ['/@mira/api-keys', '/@mira/settings/connections', 'Settings'],
    ['/@mira/templates', '/@mira/settings/saved', 'Settings'],
    ['/@mira/templates/tags', '/@mira/settings/saved', 'Settings'],
    ['/@mira/templates/descriptions', '/@mira/settings/saved', 'Settings'],
    ['/@mira/templates/prices', '/@mira/sales?prices=1', null],
    ['/@mira/templates?tab=prices', '/@mira/sales?prices=1', null],
    ['/@mira/price-presets', '/@mira/sales?prices=1', null],
    ['/@mira/nowhere', '/@mira/nowhere', 'Page not found'],
  ])('%s opens %s', async (old, now, title) => {
    await open(old);
    await waitFor(() => expect(address()).toBe(now), { timeout: 10_000 });
    if (title) {
      expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
      await waitFor(() => expect(document.title).toBe(`${title} · mira · Isekai`));
    } else {
      expect(screen.queryByText('Page not found')).not.toBeInTheDocument();
    }
  });

  it('an old link of a post opens the tab that it is in now, with its panel', async () => {
    const post = fake.world.accounts[0].posts.find(({ state }) => state === 'failed')!;
    await open(`/@mira/deviations/${post.id}`);
    await waitFor(() => expect(address()).toBe(`/@mira/posts/failed?post=${post.id}`));
    expect(await screen.findByRole('dialog', { name: post.title })).toBeInTheDocument();
  });

  it('shows the pages for admins to nobody else', async () => {
    await open('/@kenji/settings/people');
    expect(await screen.findByText('There is nothing at this address.')).toBeInTheDocument();
    expect(requests('/admin/')).toBe(0);
  });
});

describe('the account of a tab', () => {
  it('is the one in the address, for every request', async () => {
    await open('/@kenji/posts/ready');
    await postsPage();
    await waitFor(() => expect(requests('/posts?tab=ready')).toBe(1));
    for (const [url, init] of fetchMock.mock.calls) {
      if (/\/api\/(auth|config)\//.test(url)) continue;
      expect(init!.headers).toMatchObject({ 'X-Isekai-Account': 'account-kenji' });
    }
    expect(localStorage.getItem('isekai:last-account')).toBe('account-kenji');
  });

  it('without one in the address is the one used last, on the same page', async () => {
    localStorage.setItem('isekai:last-account', 'account-kenji');
    await open('/draft?q=ember');
    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith('/@kenji/draft?q=ember'));
    expect(requests('/posts')).toBe(0);
  });

  it('without one in the address is the first one on a new computer', async () => {
    await open('/');
    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith('/@mira/'));
  });

  it('that is not signed in is never replaced by another one', async () => {
    fake.world.signedOut.add('account-kenji');
    await open('/@kenji/posts/ready');
    expect(await screen.findByRole('button', { name: 'Sign in to kenji' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open mira' })).toHaveAttribute('href', '/@mira/');
    expect(requests('/posts')).toBe(0);
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('that was signed out in another tab is noticed with the next request', async () => {
    await open('/@kenji/posts/ready');
    await postsPage();
    fake.handle({ method: 'POST', url: '/auth/sign-out', body: { accountId: 'account-kenji' } });
    const { templates } = await import('./lib/api/saved');
    await act(() => templates.list('tag').then(undefined, () => {}));

    expect(await screen.findByRole('button', { name: 'Sign in to kenji' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Posts' })).not.toBeInTheDocument();
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('is asked for again when Back shows the page as it was left', async () => {
    await open('/@kenji/posts/ready');
    await postsPage();
    fake.world.signedOut.add('account-kenji');
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    expect(await screen.findByRole('button', { name: 'Sign in to kenji' })).toBeInTheDocument();
  });

  it('stays the same when it gets another name, also if another one takes the old name', async () => {
    await open('/@mira/posts/ready');
    await postsPage();
    fake.world.accounts[0].account.username = 'mira2';
    fake.world.accounts[1].account.username = 'mira';
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    await screen.findAllByRole('button', { name: 'Account mira2' });
    const { request } = await import('./lib/request');
    await act(() => request('/posts/counts'));
    expect(fetchMock.mock.calls.at(-1)![1]!.headers).toMatchObject({
      'X-Isekai-Account': 'account-mira',
    });
  });
});

describe('the session (H10)', () => {
  it('stays on the page and offers Retry when the server is down at the start', async () => {
    answers['/auth/session'] = outage;
    const user = await open('/@mira/posts/ready');
    expect(await screen.findByText('Isekai is restarting')).toBeInTheDocument();
    expect(leaveTo).not.toHaveBeenCalled();

    answers = {};
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await postsPage()).toBeInTheDocument();
  });

  it('goes to the login and keeps the page when nobody is signed in', async () => {
    answers['/auth/session'] = unauthorized;
    await open('/@mira/sales?prices=1');
    await waitFor(() =>
      expect(leaveTo).toHaveBeenCalledWith('/login?returnTo=%2F%40mira%2Fsales%3Fprices%3D1')
    );
  });

  it('goes to the login when it ends while the app is open', async () => {
    await open('/@mira/posts/ready');
    await postsPage();

    answers['/'] = unauthorized;
    const { templates } = await import('./lib/api/saved');
    await act(() => templates.list('tag').then(undefined, () => {}));

    await waitFor(() =>
      expect(leaveTo).toHaveBeenCalledWith(
        '/login?error=session_expired&returnTo=%2F%40mira%2Fposts%2Fready'
      )
    );
  });

  it('does not end when DeviantArt refuses a request', async () => {
    answers['/galleries/all'] = () => ({
      status: 401,
      body: { error: 'DeviantArt did not accept the token' },
    });
    await open('/@mira/folders');
    expect(await screen.findByText('DeviantArt did not accept the token')).toBeInTheDocument();
    await waitFor(() => expect(requests('/auth/session')).toBeGreaterThan(1));
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('says so when signing out fails, and stays signed in (FL12)', async () => {
    const user = await open('/@mira/posts/ready');
    await postsPage();
    answers['/auth/sign-out'] = outage;

    await user.click(screen.getAllByRole('button', { name: 'Account mira' })[0]);
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out of mira' }));

    expect(await screen.findByText('You are still signed in')).toBeInTheDocument();
    expect(leaveTo).not.toHaveBeenCalled();
  });

  it('signs out one account and opens the next', async () => {
    const user = await open('/@mira/posts/ready');
    await postsPage();
    await user.click(screen.getAllByRole('button', { name: 'Account mira' })[0]);
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out of mira' }));
    await waitFor(() => expect(leaveTo).toHaveBeenCalledWith('/'));
    expect([...fake.world.signedOut]).toEqual(['account-mira']);
  });

  it('saves nothing for all accounts but which one was used last', async () => {
    await open('/@mira/posts/ready');
    await postsPage();
    const names = [localStorage, sessionStorage].flatMap((storage) =>
      Array.from({ length: storage.length }, (_, index) => storage.key(index)!)
    );
    expect(names.filter((name) => !name.startsWith('isekai:account-mira:'))).toEqual([
      'isekai:last-account',
    ]);
  });
});

describe('the DeviantArt connection (M21)', () => {
  const banner = 'Nothing is posted for mira until you reconnect it';
  const lose = () => {
    fake.world.accounts[0].account.needsReconnect = true;
  };
  const later = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);
  afterEach(() => vi.restoreAllMocks());

  it('is checked again when the tab gets the focus, and the page stays', async () => {
    await open('/@mira/posts/ready');
    const title = await postsPage();
    lose();
    later(60_000);
    fireEvent.focus(window);
    expect(await screen.findByText(banner)).toBeInTheDocument();
    expect(title).toBeInTheDocument();
  });

  it('is checked every few minutes', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    await open('/@mira/posts/ready');
    await postsPage();
    lose();
    const tick = interval.mock.calls.find(([, ms]) => ms === 5 * 60_000)![0] as () => void;
    act(() => tick());
    expect(await screen.findByText(banner)).toBeInTheDocument();
  });

  it('keeps the page when the check itself fails', async () => {
    await open('/@mira/posts/ready');
    await postsPage();
    answers['/auth/session'] = outage;
    const before = requests('/auth/session');
    later(60_000);
    fireEvent.focus(window);
    await waitFor(() => expect(requests('/auth/session')).toBe(before + 1));
    expect(await postsPage()).toBeInTheDocument();
  });
});

describe('the frame', () => {
  it('keeps the menu when a page breaks, and Retry works (C4)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answers['/posts?tab=ready'] = () => ({ status: 200, body: { items: [null], total: 1 } });
    const user = await open('/@mira/posts/ready');
    expect(await screen.findByText('This page stopped working')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^Review/ }).length).toBeGreaterThan(0);

    answers = {};
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await postsPage()).toBeInTheDocument();
  });

  it('shows one banner: the pause', async () => {
    fake.use('paused');
    const user = await open('/@mira/review');
    expect(await screen.findByText(/^Posting is paused until .* WIB\.$/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Resume now' }));
    await user.click(await screen.findByRole('button', { name: 'Resume posting' }));
    await waitFor(() => expect(screen.queryByText(/^Posting is paused/)).not.toBeInTheDocument());
  });
});
