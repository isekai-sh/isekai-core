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

let service: typeof import('./index.js');

beforeEach(async () => {
  vi.resetModules(); // Each test starts without an outage
  vi.stubEnv('DATABASE_URL', 'postgresql://user:secret@db.test:5433/isekai');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  service = await import('./index.js');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** What Prisma throws: the query first, the cause on the last line. */
function prismaError(reason: string): Error {
  const error = new Error(`\nInvalid \`prisma.user.count()\` invocation:\n\n\n${reason}`);
  error.name = 'PrismaClientKnownRequestError';
  return error;
}
const networkError = (code: string, details: object) =>
  Object.assign(new Error(`connect ${code}`), { code, ...details });

it('logs an outage once when it starts and once when it ends', () => {
  const outage = service.createOutageLog('Test');
  outage.up();
  expect(console.log).not.toHaveBeenCalled();

  for (let round = 1; round <= 2; round++) {
    outage.down('refused');
    outage.down('refused');
    outage.up();
    outage.up();
    expect(console.error).toHaveBeenCalledTimes(round);
    expect(console.log).toHaveBeenCalledTimes(round);
  }
  expect(console.error).toHaveBeenCalledWith('Test: no connection, trying again: refused');
  expect(console.log).toHaveBeenCalledWith('Test: connected again');
});

describe('a failure because PostgreSQL is down', () => {
  it.each([
    prismaError("Can't reach database server at db.test:5433"),
    prismaError('Server has closed the connection.'),
    prismaError(
      'Raw query failed. Code: `57P01`. Message: `terminating connection due to administrator command`'
    ),
    prismaError('connect EHOSTUNREACH 192.0.2.1:5433'),
    new Error('Connection terminated unexpectedly'),
    new Error('Client has encountered a connection error and is not queryable'),
    networkError('ECONNREFUSED', { port: 5433 }),
    networkError('ENOTFOUND', { hostname: 'db.test' }),
    Object.assign(new AggregateError([networkError('ECONNREFUSED', { port: 5433 })]), {
      code: 'ECONNREFUSED',
    }),
  ])('is one line for all work that fails: $message', (error) => {
    for (let i = 0; i < 3; i++) service.logFailure(`Job ${i} failed:`, error);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringMatching(/^\[PostgreSQL\] Database: no connection, trying again: .+$/)
    );
  });
});

it.each([
  prismaError('Unique constraint failed on the fields: (`id`)'),
  prismaError('Raw query failed. Code: `42P01`. Message: `relation does not exist`'),
  networkError('ECONNREFUSED', { port: 9000 }),
  new Error('ECONNREFUSED'),
  'text',
])('still logs every other failure with the error: %s', (error) => {
  service.logFailure('Job failed:', error);
  service.logFailure('Job failed:', error);
  expect(console.error).toHaveBeenCalledTimes(2);
  expect(console.error).toHaveBeenCalledWith('Job failed:', error);
});

it('leaves a Redis outage to the connection, which logs it', () => {
  service.logFailure('Job failed:', new Error('Connection is closed.'));
  expect(console.error).not.toHaveBeenCalled();
});
