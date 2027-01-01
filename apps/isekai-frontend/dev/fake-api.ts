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

import type { IncomingMessage } from 'node:http';
import type { Plugin } from 'vite';
import { createFakeApi } from '../src/fixtures/fake/server';
import { SCENARIOS, type Scenario } from '../src/fixtures/world';

const isScenario = (value: string): value is Scenario =>
  (SCENARIOS as readonly string[]).includes(value);

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const isJson = request.headers['content-type']?.startsWith('application/json');
  return isJson && chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
}

/**
 * Serves the whole app with made-up data: `pnpm --filter isekai-frontend dev:fake`. Open
 * /fake/empty, /fake/paused and so on for the other states. Nothing leaves this computer.
 */
export function fakeApi(): Plugin {
  const api = createFakeApi();
  return {
    name: 'isekai-fake-api',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? '/';

        const scenario = /^\/fake\/([a-z]+)$/.exec(url)?.[1];
        if (scenario) {
          if (isScenario(scenario)) api.use(scenario);
          response.statusCode = isScenario(scenario) ? 302 : 404;
          response.setHeader('Location', '/');
          response.end(`States: ${SCENARIOS.join(', ')}`);
          return;
        }
        if (!url.startsWith('/api/')) return next();

        void (async () => {
          const { status, body, delayMs } = api.handle({
            method: request.method ?? 'GET',
            url: url.slice('/api'.length),
            headers: request.headers as Record<string, string>,
            body: await bodyOf(request),
          });
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          response.statusCode = status;
          response.setHeader('Content-Type', 'application/json');
          response.setHeader('Cache-Control', 'no-store');
          response.end(body === undefined ? undefined : JSON.stringify(body));
        })().catch(next);
      });
    },
  };
}
