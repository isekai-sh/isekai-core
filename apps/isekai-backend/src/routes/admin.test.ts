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

vi.mock('../db/index.js', () => ({ prisma: { user: { findMany: vi.fn() } } }));
vi.mock('../middleware/auth.js', () => ({ authMiddleware: vi.fn(), requireAdmin: vi.fn() }));
vi.mock('../lib/logger.js', () => ({ logger: { error: vi.fn() } }));
vi.mock('../lib/env.js', () => ({ env: {} }));
vi.mock('../lib/user-cleanup.js', () => ({ cleanupUserData: vi.fn() }));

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
