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

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { healthHandler, readyHandler, type Check } from './readiness.js';

let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function ask(handler: ReturnType<typeof readyHandler> | ReturnType<typeof healthHandler>) {
  const answer = { status: 0, body: {} as Record<string, unknown> };
  await handler(null, {
    status(code) {
      answer.status = code;
      return { json: (body) => (answer.body = body as Record<string, unknown>) };
    },
  });
  return answer;
}

it('is ready when everything passes', async () => {
  const answer = await ask(
    readyHandler('test', { database: async () => [1], workers: () => true })
  );
  expect(answer).toMatchObject({
    status: 200,
    body: { status: 'ready', checks: { database: true, workers: true } },
  });
});

it('names the check that fails, but not why', async () => {
  const handler = readyHandler('test', {
    database: () => Promise.reject(new Error('password rejected at db.internal:5432')),
    redis: async () => {},
    workers: () => false,
  });
  const answer = await ask(handler);
  expect(answer).toMatchObject({
    status: 503,
    body: { status: 'not_ready', checks: { database: false, redis: true, workers: false } },
  });
  expect(JSON.stringify(answer.body)).not.toMatch(/password|internal/);

  // The log has the reason, once per outage
  await ask(handler);
  expect(error).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('password rejected'));
});

it('answers after two seconds when a check hangs, and does not pile them up', async () => {
  const check = vi.fn<Check>(() => new Promise(() => {}));
  const handler = readyHandler('test', { redis: check });
  for (let i = 0; i < 3; i++) {
    const answer = ask(handler);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await answer).status).toBe(503);
  }
  expect(check).toHaveBeenCalledTimes(1);
});

it('is healthy whatever the state of other services', async () => {
  expect(await ask(healthHandler('test'))).toMatchObject({
    status: 200,
    body: { status: 'healthy', service: 'test', version: 'dev', commit: 'unknown' },
  });
});

it('says which build it is', async () => {
  vi.stubEnv('BUILD_VERSION', '1.2.3');
  vi.stubEnv('BUILD_COMMIT', 'abc123');
  expect((await ask(healthHandler('test'))).body).toMatchObject({
    version: '1.2.3',
    commit: 'abc123',
  });
  vi.unstubAllEnvs();
});
