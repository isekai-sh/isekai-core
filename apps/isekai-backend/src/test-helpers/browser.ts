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

import type { Express } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { vi } from 'vitest';
import { ACCOUNT_HEADER } from '@isekai/shared/api';

/** DeviantArt as far as a login needs it. Everything else outside this computer is refused. */
export function fakeDeviantArt() {
  const realFetch = globalThis.fetch;
  const site = {
    /** Who is signed in on deviantart.com. Null: it answers with an error. */
    visitor: null as { userid: string; username: string; usericon?: string } | null,
    /** Runs while it answers, for what happens in another tab during a login */
    meanwhile: async () => {},
    /** The codes that were traded for tokens */
    codes: [] as string[],
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname !== 'www.deviantart.com') throw new Error(`${url.hostname} is not faked`);
    if (url.pathname === '/oauth2/token') {
      const code = new URLSearchParams(String(init!.body)).get('code')!;
      site.codes.push(code);
      await site.meanwhile();
      const tokens = { access_token: `access-${code}`, refresh_token: `refresh-${code}` };
      return json({ ...tokens, expires_in: 3600 });
    }
    return site.visitor ? json(site.visitor) : json({ error: 'server_error' }, 500);
  });
  return site;
}

export async function listen(app: Express): Promise<{ server: Server; base: string }> {
  const server = await new Promise<Server>((done) => {
    const started = app.listen(0, '127.0.0.1', () => done(started));
  });
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export interface Answer {
  status: number;
  body: any;
  headers: Headers;
}

/** A browser with one cookie for all its tabs. */
export class Browser {
  cookie = '';

  constructor(private base: string) {}

  async send(
    method: string,
    path: string,
    {
      account,
      body,
      headers = {},
      cookie = this.cookie,
    }: {
      account?: string;
      body?: unknown;
      headers?: Record<string, string>;
      /** Instead of its own, for a request that left earlier */
      cookie?: string;
    } = {}
  ): Promise<Answer> {
    const response = await fetch(this.base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(account === undefined ? {} : { [ACCOUNT_HEADER]: account }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = response.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not every answer is JSON
    }
    return { status: response.status, body: parsed, headers: response.headers };
  }

  get = (path: string, account?: string) => this.send('GET', path, { account });
  post = (path: string, body: unknown, account?: string) =>
    this.send('POST', path, { account, body });

  /** The names in the account menu. Empty if nobody is signed in. */
  async accounts(): Promise<string[]> {
    const { body } = await this.get('/api/auth/session');
    return (body.accounts ?? []).map(({ username }: { username: string }) => username);
  }

  /** Starts a login and returns what DeviantArt gets. */
  async startLogin(input: object): Promise<URLSearchParams> {
    const { status, body } = await this.post('/api/auth/start', { returnTo: '/', ...input });
    if (status !== 200) throw new Error(`The login did not start: ${JSON.stringify(body)}`);
    return new URL(body.url).searchParams;
  }

  /** What the browser does when DeviantArt sends it back. Returns the page that opens. */
  async comeBack(query: Record<string, string>): Promise<URL> {
    const { headers, status } = await this.get(
      `/api/auth/deviantart/callback?${new URLSearchParams(query)}`
    );
    if (status !== 302) throw new Error(`The login answered ${status}`);
    return new URL(headers.get('location')!);
  }

  /** A whole login with whoever is signed in on deviantart.com. */
  async login(input: object = { intent: 'sign_in' }): Promise<URL> {
    const state = (await this.startLogin(input)).get('state')!;
    return this.comeBack({ state, code: `code-${state.slice(0, 8)}` });
  }
}

export interface AppRoute {
  method: string;
  path: string;
}

/**
 * Every route that an app really has, so that a new one cannot be forgotten. A router without
 * routes counts as one.
 */
export function routesOf(app: Express): AppRoute[] {
  const found: AppRoute[] = [];
  const walk = (stack: any[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          found.push({ method: method.toUpperCase(), path: prefix + layer.route.path });
        }
      } else if (layer.handle.stack) {
        // Such as /^\/api\/posts\/?(?=\/|$)/i
        const mount = layer.regexp.fast_slash
          ? ''
          : layer.regexp.source.replace('\\/?(?=\\/|$)', '').replace(/\\(.)/g, '$1').slice(1);
        const before = found.length;
        walk(layer.handle.stack, prefix + mount);
        if (found.length === before) found.push({ method: 'GET', path: prefix + mount });
      }
    }
  };
  walk((app as any)._router.stack, '');
  return found.map(({ method, path }) => ({ method, path: path.replace(/(.)\/$/, '$1') }));
}
