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

import 'express-async-errors';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

// A throwaway database with the current migrations applied
const isConfigured = vi.hoisted(() => {
  const { INTEGRATION_DATABASE_URL } = process.env;
  if (!INTEGRATION_DATABASE_URL) return false;
  process.env.DATABASE_URL = INTEGRATION_DATABASE_URL;
  process.env.REDIS_URL ??= 'redis://localhost:1';
  return true;
});
vi.mock('../lib/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../lib/env.js', () => ({ env: {} }));
vi.mock('../lib/user-cleanup.js', () => ({ countMayBeLivePosts: vi.fn(), removeMember: vi.fn() }));

describe.skipIf(!isConfigured)('roles', () => {
  let prisma: any;
  let server: Server;
  let url: string;

  async function setRole(by: string, id: string, role: string) {
    const response = await fetch(`${url}/admin/team/${id}`, {
      method: 'PATCH',
      headers: { 'x-user': by, 'content-type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    return response.status;
  }
  const admins = async () =>
    (await prisma.instanceUser.findMany({ where: { role: 'admin' }, orderBy: { id: 'asc' } })).map(
      ({ id }: { id: string }) => id
    );

  beforeAll(async () => {
    vi.doMock('../middleware/auth.js', () => ({
      authMiddleware: async (req: any, _res: unknown, next: () => void) => {
        req.user = await prisma.user.findUnique({ where: { id: req.headers['x-user'] } });
        next();
      },
      // As if the check had passed just before somebody took the role away
      requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
    }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ({ prisma } = await import('../db/index.js'));
    const { adminRouter } = await import('./admin.js');
    const { errorHandler } = await import('../middleware/error.js');
    const app = express();
    app.use(express.json());
    app.use('/admin', adminRouter);
    app.use(errorHandler);
    await new Promise<void>((resolve) => (server = app.listen(0, '127.0.0.1', resolve)));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE users, instance_users CASCADE');
    for (const [id, role] of [
      ['ann', 'admin'],
      ['ben', 'member'],
    ]) {
      await prisma.user.create({
        data: {
          id,
          deviantartId: `da-${id}`,
          username: id,
          accessToken: 'a',
          refreshToken: 'r',
          tokenExpiresAt: new Date(),
          refreshTokenExpiresAt: new Date(),
        },
      });
      await prisma.instanceUser.create({
        data: { id, daUserId: `da-${id}`, daUsername: id, role },
      });
    }
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise((resolve) => server?.close(resolve));
    await prisma?.$disconnect();
  });

  it('makes a member an admin and back', async () => {
    expect(await setRole('ann', 'ben', 'admin')).toBe(200);
    expect(await admins()).toEqual(['ann', 'ben']);
    expect(await setRole('ann', 'ben', 'member')).toBe(200);
    expect(await admins()).toEqual(['ann']);
  });

  it('keeps the only admin, also when two give the role up at once', async () => {
    expect(await setRole('ann', 'ann', 'member')).toBe(409);
    await setRole('ann', 'ben', 'admin');
    const codes = await Promise.all([
      setRole('ann', 'ann', 'member'),
      setRole('ben', 'ben', 'member'),
    ]);
    expect(codes.sort()).toEqual([200, 409]);
    expect(await admins()).toHaveLength(1);
  });

  it('refuses somebody who lost the role a moment ago, other roles and unknown people', async () => {
    expect(await setRole('ben', 'ben', 'admin')).toBe(403);
    expect(await setRole('ann', 'ben', 'owner')).toBe(400);
    expect(await setRole('ann', 'nobody', 'admin')).toBe(404);
    expect(await admins()).toEqual(['ann']);
  });

  it('makes the agents of a former admin ask before they publish', async () => {
    await setRole('ann', 'ben', 'admin');
    await prisma.agentKey.create({
      data: {
        name: 'Agent',
        keyHash: 'hash',
        keyPrefix: 'isa_test',
        userId: 'ben',
        permissions: ['publish'],
        expiresAt: new Date(Date.now() + 86_400_000),
        publishNeedsApproval: false,
      },
    });
    await setRole('ann', 'ben', 'member');
    expect((await prisma.agentKey.findFirst()).publishNeedsApproval).toBe(true);
  });
});
