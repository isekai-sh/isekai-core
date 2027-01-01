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

/**
 * The API without a server, a database or DeviantArt: answers in memory and remembers changes.
 * `pnpm dev:fake` serves it (dev/fake-api.ts), and tests can put it behind `fetch`.
 */
import { ACCOUNT_HEADER, type ApiErrorBody } from '@isekai/shared/api';
import { createWorld, type AccountData, type Scenario, type World } from '../world';
import { automationRoutes } from './automations';
import { folderRoutes } from './folders';
import { homeRoutes } from './home';
import { postRoutes } from './posts';
import { saleRoutes } from './sales';
import { sessionRoutes } from './session';
import { settingsRoutes } from './settings';
import { uploadRoutes } from './uploads';

export interface FakeRequest {
  method: string;
  /** "/posts?tab=ready", without /api */
  url: string;
  headers?: Record<string, string>;
  body?: any;
}
export interface FakeAnswer {
  status: number;
  /** Undefined: no body */
  body: unknown;
  delayMs: number;
}

export interface Context {
  world: World;
  /** The account that the request names. Undefined for routes that need none. */
  data: AccountData;
  params: Record<string, string>;
  query: URLSearchParams;
  body: any;
  now: Date;
}
/** By "GET /posts/:id". Returns the body of a 200, or throws a FakeError. */
export type Routes = Record<string, (context: Context) => unknown>;

export class FakeError extends Error {
  constructor(
    public status: number,
    message: string,
    public details: Partial<ApiErrorBody> & Record<string, unknown> = {}
  ) {
    super(message);
  }
}
export const notFound = () => new FakeError(404, 'This was not found. It may have been deleted.');

/** Like the real API and the storage, these work without the header. */
const WITHOUT_ACCOUNT = /^\/(auth|config|fake)\//;

const routes = Object.entries({
  ...sessionRoutes,
  ...postRoutes,
  ...homeRoutes,
  ...automationRoutes,
  ...saleRoutes,
  ...folderRoutes,
  ...settingsRoutes,
  ...uploadRoutes,
} satisfies Routes)
  .map(([key, answer]) => {
    const [method, path] = key.split(' ');
    return { method, parts: path.split('/'), isExact: !path.includes(':'), answer };
  })
  // /posts/counts before /posts/:id
  .sort((a, b) => Number(b.isExact) - Number(a.isExact));

function find(method: string, path: string) {
  const parts = path.split('/');
  for (const route of routes) {
    if (route.method !== method || route.parts.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const fits = route.parts.every((part, index) => {
      if (!part.startsWith(':')) return part === parts[index];
      params[part.slice(1)] = decodeURIComponent(parts[index]);
      return true;
    });
    if (fits) return { answer: route.answer, params };
  }
  throw new FakeError(404, `The fake API has no ${method} ${path}. Add it in src/fixtures/fake.`);
}

export interface FakeApi {
  world: World;
  handle(request: FakeRequest): FakeAnswer;
  /** Starts over in another state */
  use(scenario: Scenario): void;
}

export function createFakeApi(
  scenario: Scenario = 'full',
  clock: () => Date = () => new Date()
): FakeApi {
  const api: FakeApi = {
    world: createWorld(scenario, clock()),
    use: (next) => {
      api.world = createWorld(next, clock());
    },
    handle: ({ method, url, headers = {}, body }) => {
      const { world } = api;
      const { pathname, searchParams: query } = new URL(url, 'http://fake.test');
      const delayMs = world.scenario === 'slow' ? 2_000 : 0;
      try {
        const { answer, params } = find(method.toUpperCase(), pathname);
        const data = WITHOUT_ACCOUNT.test(pathname) ? undefined : accountOf(world, headers);
        if (data && world.scenario === 'failing') {
          throw new FakeError(500, 'Something went wrong on the server. Try again.');
        }
        const now = clock();
        const result = answer({ world, data: data!, params, query, body: body ?? {}, now });
        return { status: result === undefined ? 204 : 200, body: result, delayMs };
      } catch (error) {
        if (!(error instanceof FakeError)) throw error;
        const { status, message, details } = error;
        return { status, body: { error: message, message, ...details }, delayMs };
      }
    },
  };
  return api;
}

function accountOf(world: World, headers: Record<string, string>): AccountData {
  const id = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === ACCOUNT_HEADER.toLowerCase()
  )?.[1];
  if (!id) {
    throw new FakeError(400, 'The request does not say which account it is for.', {
      code: 'account_required',
    });
  }
  const data = world.accounts.find(({ account }) => account.id === id);
  if (!data || world.signedOut.has(id)) {
    throw new FakeError(403, 'This account is not signed in here.', {
      code: 'account_not_signed_in',
    });
  }
  return data;
}
