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

import { vi } from 'vitest';
import { createFakeApi, type FakeApi } from '@/fixtures/fake/server';
import type { AccountData, Scenario } from '@/fixtures/world';
import { setRequestAccount } from '@/lib/request';
import { setServerTimeZone } from '@/lib/timezone';
import { FIXTURE_TIME_ZONE } from '@/fixtures/rows';
import { useServerTimeStore } from '@/stores/server-time';
import { useSessionStore } from '@/stores/session';

export interface SentRequest {
  method: string;
  /** "/posts?tab=ready" */
  url: string;
  body: any;
  headers: Record<string, string>;
}

/** Puts the fake API behind `fetch`. Returns the requests, which grow as they are sent. */
export function stubFetch(api: FakeApi): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.stubGlobal('fetch', async (address: string, init: RequestInit = {}) => {
    const request = {
      method: init.method ?? 'GET',
      url: address.replace(/^\/api/, ''),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    sent.push(request);
    const { status, body } = api.handle(request);
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      // Without the wait before another try of a read
      headers: { 'Content-Type': 'application/json', 'Retry-After': '10' },
    });
  });
  return sent;
}

/**
 * For tests of pages and components: signed in as mira, with the fake API. Undo it with
 * `vi.unstubAllGlobals()`.
 */
export function signInToFakeApi(scenario: Scenario = 'full'): {
  api: FakeApi;
  sent: SentRequest[];
  /** What the account has. Change it to get another answer. */
  data: AccountData;
} {
  const api = createFakeApi(scenario);
  const sent = stubFetch(api);
  const [data] = api.world.accounts;
  const accounts = api.world.accounts.map(({ account }) => account);
  setServerTimeZone(FIXTURE_TIME_ZONE);
  useServerTimeStore.setState({ status: 'ready' });
  setRequestAccount(data.account.id);
  useSessionStore.setState({
    status: 'ready',
    accounts,
    account: data.account,
    error: null,
    hasExpired: false,
  });
  return { api, sent, data };
}
