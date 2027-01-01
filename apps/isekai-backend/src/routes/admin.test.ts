/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockRequest, createMockResponse } from '../test-helpers/express-mock.js';
import { adminRouter } from './admin.js';
import { prisma } from '../db/index.js';
import { authMiddleware, requireAdmin } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';
import { logger } from '../lib/logger.js';
import { countMayBeLivePosts, removeMember } from '../lib/user-cleanup.js';

vi.mock('../db/index.js', () => ({
  prisma: {
    user: { findMany: vi.fn() },
    instanceUser: { findMany: vi.fn(), findUnique: vi.fn() },
  },
}));
vi.mock('../middleware/auth.js', () => ({ authMiddleware: vi.fn(), requireAdmin: vi.fn() }));
vi.mock('../lib/logger.js', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock('../lib/env.js', () => ({ env: {} }));
vi.mock('../lib/user-cleanup.js', () => ({ countMayBeLivePosts: vi.fn(), removeMember: vi.fn() }));

describe('administrator account health', () => {
  beforeEach(() => vi.resetAllMocks());

  async function getHealth() {
    const layer = adminRouter.stack.find((entry) => entry.route?.path === '/account-health');
    const res = createMockResponse();
    await layer!.route.stack[0].handle(createMockRequest(), res);
    return res;
  }

  it('requires authentication and administrator access before route handlers', () => {
    expect(adminRouter.stack[0].handle).toBe(authMiddleware);
    expect(adminRouter.stack[1].handle).toBe(requireAdmin);
  });

  it('returns only health fields, with reconnect status for expired and rejected credentials', async () => {
    const now = new Date();
    const active = {
      id: 'account-1',
      username: 'artist',
      avatarUrl: null,
      deviantArtAuthState: 'active',
      tokenExpiresAt: new Date(now.getTime() + 3600000),
      refreshTokenExpiresAt: new Date(now.getTime() + 86400000),
      lastTokenValidatedAt: now,
      lastRefreshTokenRefresh: now,
      lastRefreshAttemptAt: now,
      authFailureCode: null,
      authFailureAt: null,
      _count: { deviations: 3, automations: 2 },
      accessToken: 'private-test-access-token',
      refreshToken: 'private-test-refresh-token',
    };
    vi.mocked(prisma.user.findMany).mockResolvedValue([
      active,
      {
        ...active,
        id: 'account-2',
        deviantArtAuthState: 'reauth_required',
        authFailureCode: 'invalid_grant',
        authFailureAt: now,
      },
      {
        ...active,
        id: 'account-3',
        refreshTokenExpiresAt: new Date(0),
        lastTokenValidatedAt: null,
        lastRefreshTokenRefresh: null,
        lastRefreshAttemptAt: null,
      },
    ] as never);
    const res = await getHealth();
    const payload = vi.mocked(res.json!).mock.calls[0][0];
    expect(
      payload.accounts.map((account: { needsReauth: boolean }) => account.needsReauth)
    ).toEqual([false, true, true]);
    expect(payload.accounts[0]).toEqual({
      id: active.id,
      username: active.username,
      avatarUrl: null,
      state: 'active',
      needsReauth: false,
      accessTokenExpiresAt: active.tokenExpiresAt.toISOString(),
      refreshTokenEstimatedExpiresAt: active.refreshTokenExpiresAt.toISOString(),
      lastValidatedAt: now.toISOString(),
      lastSuccessfulRefreshAt: now.toISOString(),
      lastRefreshAttemptAt: now.toISOString(),
      failureCode: null,
      failureAt: null,
      scheduledCount: 3,
      enabledAutomationCount: 2,
    });
    expect(payload.accounts[1].failureAt).toBe(now.toISOString());
    expect(payload.accounts[2].lastValidatedAt).toBeNull();
    expect(JSON.stringify(payload)).not.toContain('private-test');
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.not.objectContaining({ accessToken: true }),
      })
    );
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.not.objectContaining({ refreshToken: true }),
      })
    );
  });

  it('returns a generic error when the database is unavailable', async () => {
    vi.mocked(prisma.user.findMany).mockRejectedValue(new Error('Private database detail'));
    const res = await getHealth();
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Failed to list account health' });
  });
});

describe('removing a team member', () => {
  const member = { id: 'm1', daUserId: 'da-1', daUsername: 'artist', role: 'member' };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.instanceUser.findUnique).mockResolvedValue(member as never);
  });

  async function remove(query: object = {}) {
    const layer = adminRouter.stack.find((entry) => entry.route?.path === '/team/:id');
    const res = createMockResponse();
    const req = createMockRequest({
      params: { id: 'm1' },
      query,
      user: { id: 'u-admin' },
    } as never);
    await layer!.route.stack[0].handle(req, res);
    return res;
  }

  it('reports what was cleaned up', async () => {
    const counts = { jobsCancelled: 1, filesQueued: 2, cacheKeysDeleted: 3 };
    vi.mocked(removeMember).mockResolvedValue({ userId: 'u1', ...counts });
    const res = await remove();
    expect(removeMember).toHaveBeenCalledWith(member, expect.objectContaining({ isWarned: false }));
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, cleanup: counts })
    );
    expect(logger.info).toHaveBeenCalledWith(
      'Team member removed',
      expect.objectContaining({ removedBy: 'u-admin' })
    );
  });

  it('passes on that the admin was warned', async () => {
    vi.mocked(removeMember).mockResolvedValue(null);
    await remove({ mayBeLive: 'true' });
    expect(removeMember).toHaveBeenCalledWith(member, expect.objectContaining({ isWarned: true }));
  });

  it('says why a removal was refused, and hides other errors', async () => {
    vi.mocked(removeMember).mockRejectedValueOnce(new AppError(409, 'Being published'));
    const refused = await remove();
    expect(refused.status).toHaveBeenCalledWith(409);
    expect(refused.json).toHaveBeenCalledWith({
      error: 'Being published',
      message: 'Being published',
    });

    vi.mocked(removeMember).mockRejectedValueOnce(new Error('Private database detail'));
    const failed = await remove();
    expect(failed.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(vi.mocked(failed.json!).mock.calls)).not.toContain('Private');
  });

  it('never removes an admin', async () => {
    vi.mocked(prisma.instanceUser.findUnique).mockResolvedValue({
      ...member,
      role: 'admin',
    } as never);
    const res = await remove();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(removeMember).not.toHaveBeenCalled();
  });

  it('lists how many posts of each member may already be live', async () => {
    const createdAt = new Date();
    vi.mocked(prisma.instanceUser.findMany).mockResolvedValue([
      { ...member, createdAt },
      { ...member, id: 'm2', daUserId: 'da-2', createdAt },
    ] as never);
    vi.mocked(countMayBeLivePosts).mockResolvedValue(new Map([['da-1', 2]]));
    const layer = adminRouter.stack.find((entry) => entry.route?.path === '/team');
    const res = createMockResponse();
    await layer!.route.stack[0].handle(createMockRequest(), res);
    const { users } = vi.mocked(res.json!).mock.calls[0][0];
    expect(users.map((user: { mayBeLiveCount: number }) => user.mayBeLiveCount)).toEqual([2, 0]);
  });
});
