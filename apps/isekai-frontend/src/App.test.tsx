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
import { MemoryRouter } from 'react-router-dom';

// The whole app with its real store, API client and query client. Only the network is replaced.

type Answer = [status: number, body: unknown, headers?: Record<string, string>];
// Every test loads the app anew
vi.setConfig({ testTimeout: 30_000 });

let answers: Record<string, () => Answer>;
const fetchMock = vi.fn(async (url: string) => {
  const path = url.replace(/^\/api/, '').split('?')[0];
  const [status, body, headers] = answers[path]?.() ?? [200, {}];
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
});
const requests = (path: string) =>
  fetchMock.mock.calls.filter(([url]) => url.includes(path)).length;

const USER = {
  id: 'u',
  username: 'artist',
  deviantartId: 'd',
  tokenStatus: { needsReauth: false },
};
const signedIn = (): Answer => [200, USER];
const unauthorized = (): Answer => [401, { error: 'Unauthorized', message: 'Please log in' }];
// Retry-After keeps the client from trying again, so the tests do not have to wait
const outage = (): Answer => [503, { message: 'Isekai is restarting' }, { 'Retry-After': '10' }];
const draft = { id: '1', title: 'My draft', status: 'draft', tags: [], files: [], galleryIds: [] };

async function open(path: string) {
  window.history.replaceState(null, '', path);
  vi.resetModules();
  const [{ default: App }, { createQueryClient }] = await Promise.all([
    import('./App'),
    import('./lib/query-client'),
  ]);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return userEvent.setup();
}

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  answers = {
    '/auth/me': signedIn,
    '/config/instance': () => [200, { tier: 'self-hosted', timezone: 'Asia/Jakarta' }],
    '/deviations': () => [200, { deviations: [draft], total: 1 }],
    '/review': () => [200, { deviations: [], total: 0 }],
    '/galleries/all': () => [
      200,
      { galleries: [{ folderid: 'f', name: 'Landscapes' }], hasMore: false, nextOffset: 0 },
    ],
    '/templates': () => [200, { templates: [] }],
  };
});

afterEach(() => vi.unstubAllGlobals());

describe('the session (H10)', () => {
  it('stays on the page and offers Retry when the server is down at the start', async () => {
    answers['/auth/me'] = outage;
    const user = await open('/draft');

    expect(await screen.findByText('Isekai is restarting')).toBeInTheDocument();
    expect(screen.queryByText('Continue with DeviantArt')).not.toBeInTheDocument();

    answers['/auth/me'] = signedIn;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('My draft')).toBeInTheDocument();
  });

  it('goes to the login and keeps the page when nobody is logged in', async () => {
    answers['/auth/me'] = unauthorized;
    await open('/templates?tab=prices');

    expect(await screen.findByText('Continue with DeviantArt')).toBeInTheDocument();
    expect(sessionStorage.getItem('isekai:return-to')).toBe('/templates?tab=prices');
  });

  it('goes to the login when it ends while the app is open', async () => {
    await open('/draft');
    await screen.findByText('My draft');

    answers['/auth/me'] = unauthorized;
    answers['/templates'] = unauthorized;
    const { templates } = await import('./lib/api');
    await act(() => templates.list('tag').catch(() => {}));

    expect(await screen.findByText('Session Ended')).toBeInTheDocument();
    expect(sessionStorage.getItem('isekai:return-to')).toBe('/draft');
  });

  it('does not end when DeviantArt refuses a request', async () => {
    answers['/galleries/all'] = () => [401, { error: 'DeviantArt did not accept the token' }];
    await open('/galleries');

    expect(await screen.findByText('DeviantArt did not accept the token')).toBeInTheDocument();
    await waitFor(() => expect(requests('/auth/me')).toBeGreaterThan(1));
    expect(screen.getByText('Galleries could not be loaded')).toBeInTheDocument();
  });

  it('says so when logging out fails, and stays logged in (FL12)', async () => {
    answers['/auth/logout'] = outage;
    const user = await open('/draft');
    await screen.findByText('My draft');

    await user.click(screen.getByText('A', { selector: 'span' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Log out' }));

    expect(await screen.findByText('You are still logged in')).toBeInTheDocument();
    expect(screen.getByText('My draft')).toBeInTheDocument();
    expect(screen.queryByText('Continue with DeviantArt')).not.toBeInTheDocument();
  });

  it('opens the remembered page after the login', async () => {
    sessionStorage.setItem('isekai:return-to', '/draft');
    await open('/callback');
    expect(await screen.findByText('My draft')).toBeInTheDocument();
  });
});

describe('the DeviantArt connection (M21)', () => {
  const banner = 'DeviantArt needs to be reconnected';
  const lost = (): Answer => [200, { ...USER, tokenStatus: { needsReauth: true } }];
  const later = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);

  afterEach(() => vi.restoreAllMocks());

  it('is checked again when the tab gets the focus, and the page stays', async () => {
    await open('/draft');
    const row = await screen.findByText('My draft');
    answers['/auth/me'] = lost;

    later(60_000);
    fireEvent.focus(window);

    expect(await screen.findByText(banner)).toBeInTheDocument();
    expect(row).toBeInTheDocument();
  });

  it('is checked every few minutes', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    await open('/draft');
    await screen.findByText('My draft');
    answers['/auth/me'] = lost;

    const tick = interval.mock.calls.find(([, ms]) => ms === 5 * 60_000)![0] as () => void;
    act(() => tick());

    expect(await screen.findByText(banner)).toBeInTheDocument();
  });

  it('keeps the page when the check itself fails', async () => {
    await open('/draft');
    await screen.findByText('My draft');
    answers['/auth/me'] = outage;
    const before = requests('/auth/me');

    later(60_000);
    fireEvent.focus(window);

    await waitFor(() => expect(requests('/auth/me')).toBe(before + 1));
    expect(screen.getByText('My draft')).toBeInTheDocument();
  });
});

describe('page errors (C4)', () => {
  it('opens Gallery after Draft', async () => {
    const user = await open('/draft');
    await screen.findByText('My draft');
    await waitFor(() => expect(requests('/galleries/all')).toBe(1));

    await user.click(screen.getByRole('button', { name: /^Deviation/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Gallery' }));

    expect(await screen.findByText('Landscapes')).toBeInTheDocument();
  });

  it('keeps the menu when a page breaks, and Retry or another page works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answers['/deviations'] = () => [200, { deviations: [null], total: 1 }];
    const user = await open('/draft');

    expect(await screen.findByText('This page stopped working')).toBeInTheDocument();
    answers['/deviations'] = () => [200, { deviations: [draft], total: 1 }];
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('My draft')).toBeInTheDocument();
  });
});
