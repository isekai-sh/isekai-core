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

import { describe, expect, it, vi } from 'vitest';
import { getDeviantArtAccessToken } from './token-manager.js';

function createHarness(overrides: Record<string, unknown> = {}) {
  const state: any = {
    id: 'user-1',
    username: 'artist',
    accessToken: 'old-access',
    refreshToken: 'old-refresh',
    tokenExpiresAt: new Date(Date.now() - 1_000),
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000),
    deviantArtAuthState: 'active',
    credentialVersion: 0,
    refreshLeaseOwner: null,
    refreshLeaseExpiresAt: null,
    ...overrides,
  };

  const updateMany = vi.fn(async ({ where, data }: any) => {
    if (where.id !== state.id) return { count: 0 };
    if (
      where.credentialVersion !== undefined &&
      where.credentialVersion !== state.credentialVersion
    ) {
      return { count: 0 };
    }
    if (
      where.refreshLeaseOwner !== undefined &&
      where.refreshLeaseOwner !== state.refreshLeaseOwner
    ) {
      return { count: 0 };
    }
    if (data.refreshLeaseOwner && state.refreshLeaseOwner) return { count: 0 };

    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === 'object' && 'increment' in (value as any)) {
        state[key] += (value as any).increment;
      } else {
        state[key] = value;
      }
    }
    return { count: 1 };
  });

  const prisma: any = {
    user: {
      findUnique: vi.fn(async () => ({ ...state })),
      updateMany,
    },
  };
  return { state, prisma, updateMany };
}

const options = (prisma: any, fetchImpl: typeof fetch) => ({
  prisma,
  clientId: 'client-id',
  clientSecret: 'client-secret',
  fetchImpl,
  waitMs: 2_000,
  leaseMs: 10_000,
});

describe('getDeviantArtAccessToken', () => {
  it('returns a still-valid access token without refreshing', async () => {
    const { prisma } = createHarness({ tokenExpiresAt: new Date(Date.now() + 600_000) });
    const fetchImpl = vi.fn();

    await expect(
      getDeviantArtAccessToken('user-1', options(prisma, fetchImpl as any))
    ).resolves.toBe('old-access');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('coalesces concurrent callers into one provider refresh', async () => {
    const { prisma, state } = createHarness();
    const fetchImpl = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(
        JSON.stringify({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const tokens = await Promise.all(
      Array.from({ length: 12 }, () =>
        getDeviantArtAccessToken('user-1', options(prisma, fetchImpl as any))
      )
    );

    expect(new Set(tokens)).toEqual(new Set(['new-access']));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(state.refreshToken).toBe('new-refresh');
    expect(state.credentialVersion).toBe(1);
    expect(state.refreshLeaseOwner).toBeNull();
  });

  it('marks only a provider-confirmed invalid refresh credential for reconnect', async () => {
    const { prisma, state } = createHarness();
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: 'invalid_request',
            error_description: 'The refresh_token is invalid.',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )
    );

    await expect(
      getDeviantArtAccessToken('user-1', options(prisma, fetchImpl as any))
    ).rejects.toMatchObject({ code: 'REFRESH_TOKEN_EXPIRED' });
    expect(state.deviantArtAuthState).toBe('reauth_required');
    expect(state.authFailureCode).toBe('invalid_request');
  });

  it('does not blame an account when application credentials are rejected', async () => {
    const { prisma, state } = createHarness();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'invalid_client' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
    );

    await expect(
      getDeviantArtAccessToken('user-1', options(prisma, fetchImpl as any))
    ).rejects.toMatchObject({ code: 'DEVIANTART_CONFIG_ERROR' });
    expect(state.deviantArtAuthState).toBe('active');
    expect(state.refreshToken).toBe('old-refresh');
  });

  it('preserves stored credentials on an incomplete success response', async () => {
    const { prisma, state } = createHarness();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ access_token: 'new-access', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    );

    await expect(
      getDeviantArtAccessToken('user-1', options(prisma, fetchImpl as any))
    ).rejects.toMatchObject({ code: 'TOKEN_RESPONSE_INVALID' });
    expect(state.accessToken).toBe('old-access');
    expect(state.refreshToken).toBe('old-refresh');
  });
});
