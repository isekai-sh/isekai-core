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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMockNext,
  createMockRequest,
  createMockResponse,
} from '../test-helpers/express-mock.js';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  instanceUser: { findUnique: vi.fn() },
}));
vi.mock('../db/index.js', () => ({ prisma: db }));

import { authMiddleware, requireAdmin } from './auth.js';
import { errorHandler } from './error.js';

// Which account a request works for is tested with the whole API in accounts.test.ts
const mira = { id: 'mira', deviantartId: 'da-mira' };
const request = () =>
  createMockRequest({
    headers: { 'x-isekai-account': 'mira' },
    session: { accounts: [{ userId: 'mira', addedAt: new Date().toISOString() }] } as any,
  });

beforeEach(() => vi.clearAllMocks());

describe('authMiddleware', () => {
  it('sets the user of the named account', async () => {
    db.user.findUnique.mockResolvedValue(mira);
    const req = request();
    const next = createMockNext();
    await authMiddleware(req as any, createMockResponse() as any, next);
    expect(req.user).toEqual(mira);
    expect(next).toHaveBeenCalledWith();
  });

  it.each([
    ["Can't reach database server at postgres:5432", 503],
    ['Something else', 500],
  ])('answers "%s" with a %i, and never as if signed out', async (message, status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = Object.assign(new Error(message), { name: 'PrismaClientKnownRequestError' });
    db.user.findUnique.mockRejectedValue(failure);
    const req = request();
    const res = Object.assign(createMockResponse(), { set: vi.fn() });
    const next = createMockNext();
    await authMiddleware(req as any, res as any, next);
    expect(next).toHaveBeenCalledWith(failure);
    expect(req.user).toBeUndefined();

    errorHandler(failure, req as any, res as any, next);
    expect(res.status).toHaveBeenCalledWith(status);
    vi.restoreAllMocks();
  });
});

describe('requireAdmin', () => {
  const check = async (user: unknown) => {
    const next = createMockNext();
    await requireAdmin({ user } as any, createMockResponse() as any, next);
    return vi.mocked(next).mock.calls[0][0] as unknown as Error | undefined;
  };

  it('asks the database every time, for the account of the request', async () => {
    db.instanceUser.findUnique.mockResolvedValueOnce({ role: 'admin' });
    expect(await check(mira)).toBeUndefined();
    expect(db.instanceUser.findUnique.mock.calls[0][0].where).toEqual({ daUserId: 'da-mira' });

    for (const member of [{ role: 'member' }, null]) {
      db.instanceUser.findUnique.mockResolvedValueOnce(member);
      expect(await check(mira)).toMatchObject({ statusCode: 403 });
    }
    expect(await check(undefined)).toMatchObject({ statusCode: 403 });
  });

  it('lets nobody in when the database cannot be asked', async () => {
    const failure = new Error('down');
    db.instanceUser.findUnique.mockRejectedValueOnce(failure);
    expect(await check(mira)).toBe(failure);
  });
});
