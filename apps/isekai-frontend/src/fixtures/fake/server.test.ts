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

import { describe, expect, it } from 'vitest';
import type { PostList, Session } from '@isekai/shared/api';
import { FIXTURE_NOW } from '../rows';
import { createFakeApi } from './server';

const api = (...args: Parameters<typeof createFakeApi>) => {
  const fake = createFakeApi(args[0], args[1] ?? (() => FIXTURE_NOW));
  return {
    ...fake,
    fake,
    get: (url: string, account: string | null = 'account-mira') =>
      fake.handle({
        method: 'GET',
        url,
        headers: account ? { 'x-isekai-account': account } : {},
      }),
  };
};

describe('the fake API', () => {
  it('needs the account like the real one, and never guesses it', () => {
    const { get, fake } = api();
    expect(get('/posts', null)).toMatchObject({ status: 400, body: { code: 'account_required' } });
    expect(get('/posts', 'x')).toMatchObject({
      status: 403,
      body: { code: 'account_not_signed_in' },
    });
    expect(get('/auth/session', null).status).toBe(200);

    fake.handle({ method: 'POST', url: '/auth/sign-out', body: { accountId: 'account-kenji' } });
    expect(get('/posts', 'account-kenji').status).toBe(403);
    expect((get('/auth/session', null).body as Session).accounts).toHaveLength(1);
  });

  it('never shows a post of the other account', () => {
    const { get } = api();
    expect(get('/posts/kenji-1')).toMatchObject({
      status: 409,
      body: { code: 'other_account', accountId: 'account-kenji' },
    });
    const { items } = get('/posts?limit=100').body as PostList;
    expect(items.every(({ id }) => id.startsWith('mira-'))).toBe(true);
  });

  it('pages through a whole list without a gap or a repeat', () => {
    const { get, fake } = api();
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const url = `/posts?tab=ready&limit=20${cursor && `&cursor=${cursor}`}`;
      const page = get(url).body as PostList;
      seen.push(...page.items.map(({ id }) => id));
      cursor = page.next;
    }
    const ready = fake.world.accounts[0].posts.filter(({ state }) => state === 'ready');
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(ready.length);
  });

  it('sends rows without the details of the panel', () => {
    const { items } = api().get('/posts?tab=ready').body as PostList;
    expect(items[0]).not.toHaveProperty('description');
    expect(items[0]).toHaveProperty('check');
  });

  it('sends a post and has it live a little later', () => {
    let now = FIXTURE_NOW;
    const { get, fake } = api('full', () => now);
    const post = fake.world.accounts[0].posts.find(({ state }) => state === 'ready')!;
    fake.handle({
      method: 'POST',
      url: '/posts/publish',
      headers: { 'X-Isekai-Account': 'account-mira' },
      body: { ids: [post.id] },
    });
    expect(get(`/posts/${post.id}`).body).toMatchObject({ state: 'sending' });
    now = new Date(now.getTime() + 6_000);
    expect(get(`/posts/${post.id}`).body).toMatchObject({ state: 'published' });
  });

  it.each(['full', 'empty', 'new', 'paused', 'reconnect', 'slow'] as const)(
    'answers the pages in the state %s',
    (scenario) => {
      const { get } = api(scenario);
      for (const path of [
        ...['/home', '/coming-up', '/posts/counts', '/posts/times', '/automations', '/history'],
        ...['/sales', '/connections', '/agent-requests', '/agent-keys', '/galleries/all'],
        ...['/templates', '/price-presets', '/api-keys', '/generation/recipes', '/pause'],
      ]) {
        expect([path, get(path).status]).toEqual([path, 200]);
      }
    }
  );

  it('fails in the state failing', () => {
    const { get } = api('failing');
    expect(get('/home').status).toBe(500);
    expect(get('/auth/session', null).status).toBe(200);
  });
});
