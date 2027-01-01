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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { User } from '../db/index.js';

// Mock fetch globally
global.fetch = vi.fn();

// Create mock at hoisted scope
const { mockGetDeviantArtAccessToken } = vi.hoisted(() => ({
  mockGetDeviantArtAccessToken: vi.fn(),
}));

vi.mock('@isekai/shared', () => ({
  getDeviantArtAccessToken: mockGetDeviantArtAccessToken,
}));

// Mock dependencies
vi.mock('../db/index.js', () => ({
  prisma: {
    user: {
      update: vi.fn(),
    },
    deviation: {
      update: vi.fn(),
    },
  },
}));

vi.mock('./logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('./env.js', () => ({
  env: {
    REFRESH_TOKEN_EXPIRY_DAYS: 60,
  },
}));

// Import deviantart functions AFTER mocks are set up
import { refreshTokenIfNeeded, getRefreshTokenStatus } from './deviantart.js';
import { prisma } from '../db/index.js';

const mockPrisma = vi.mocked(prisma);
const mockFetch = vi.mocked(global.fetch);

describe('deviantart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-15T12:00:00Z'));
    mockGetDeviantArtAccessToken.mockResolvedValue('valid-token');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('getRefreshTokenStatus', () => {
    it('should return valid status for non-expired token', () => {
      const user = {
        id: 'user-1',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'), // 60 days from now
      } as User;

      const status = getRefreshTokenStatus(user);

      expect(status.isValid).toBe(true);
      expect(status.isExpiringSoon).toBe(false);
      expect(status.daysUntilExpiry).toBe(59);
      expect(status.expiresAt).toEqual(user.refreshTokenExpiresAt);
    });

    it('should return expiring soon status when within 14 days', () => {
      const user = {
        id: 'user-1',
        refreshTokenExpiresAt: new Date('2025-01-25T12:00:00Z'), // 10 days from now
      } as User;

      const status = getRefreshTokenStatus(user);

      expect(status.isValid).toBe(true);
      expect(status.isExpiringSoon).toBe(true);
      expect(status.daysUntilExpiry).toBe(10);
    });

    it('should return invalid status for expired token', () => {
      const user = {
        id: 'user-1',
        refreshTokenExpiresAt: new Date('2025-01-10T12:00:00Z'), // 5 days ago
      } as User;

      const status = getRefreshTokenStatus(user);

      expect(status.isValid).toBe(false);
      expect(status.daysUntilExpiry).toBeLessThan(0);
    });

    it('should calculate exact days until expiry', () => {
      const user = {
        id: 'user-1',
        refreshTokenExpiresAt: new Date('2025-01-16T12:00:00Z'), // Exactly 1 day
      } as User;

      const status = getRefreshTokenStatus(user);

      expect(status.daysUntilExpiry).toBe(1);
    });
  });

  describe.skip('legacy refreshTokenIfNeeded implementation', () => {
    it('should return existing access token if still valid', async () => {
      const user = {
        id: 'user-1',
        accessToken: 'existing-token',
        tokenExpiresAt: new Date('2025-01-15T12:10:00Z'), // 10 minutes from now
        refreshToken: 'refresh-token',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      const token = await refreshTokenIfNeeded(user);

      expect(token).toBe('existing-token');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should throw REFRESH_TOKEN_EXPIRED if refresh token is expired', async () => {
      const user = {
        id: 'user-1',
        username: 'testuser',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T11:00:00Z'), // Expired
        refreshToken: 'expired-refresh',
        refreshTokenExpiresAt: new Date('2025-01-10T12:00:00Z'), // Expired 5 days ago
      } as User;

      await expect(refreshTokenIfNeeded(user)).rejects.toThrow('REFRESH_TOKEN_EXPIRED');
      await expect(refreshTokenIfNeeded(user)).rejects.toMatchObject({
        code: 'REFRESH_TOKEN_EXPIRED',
        userId: 'user-1',
        username: 'testuser',
      });
    });

    it('should refresh token when access token expires within 5 minutes', async () => {
      const user = {
        id: 'user-1',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'), // 3 minutes from now
        refreshToken: 'refresh-token',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'new-access-token',
          refresh_token: 'new-refresh-token',
          expires_in: 3600,
        }),
      } as Response);

      mockPrisma.user.update.mockResolvedValueOnce({
        ...user,
        accessToken: 'new-access-token',
      } as User);

      const token = await refreshTokenIfNeeded(user);

      expect(token).toBe('new-access-token');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://www.deviantart.com/oauth2/token',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        })
      );

      expect(mockPrisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          accessToken: 'new-access-token',
          refreshToken: 'new-refresh-token',
        }),
      });
    });

    it('should calculate correct token expiry time', async () => {
      const user = {
        id: 'user-1',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'),
        refreshToken: 'refresh-token',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'new-token',
          refresh_token: 'new-refresh',
          expires_in: 3600, // 1 hour
        }),
      } as Response);

      mockPrisma.user.update.mockResolvedValueOnce(user as User);

      await refreshTokenIfNeeded(user);

      const updateCall = mockPrisma.user.update.mock.calls[0][0];
      const tokenExpiresAt = updateCall.data.tokenExpiresAt as Date;

      // Should be 1 hour from now
      const expectedExpiry = new Date('2025-01-15T13:00:00Z');
      expect(tokenExpiresAt.getTime()).toBe(expectedExpiry.getTime());
    });

    it('should calculate correct refresh token expiry', async () => {
      const user = {
        id: 'user-1',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'),
        refreshToken: 'refresh-token',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'new-token',
          refresh_token: 'new-refresh',
          expires_in: 3600,
        }),
      } as Response);

      mockPrisma.user.update.mockResolvedValueOnce(user as User);

      await refreshTokenIfNeeded(user);

      const updateCall = mockPrisma.user.update.mock.calls[0][0];
      const refreshTokenExpiresAt = updateCall.data.refreshTokenExpiresAt as Date;

      // Should be 60 days from now
      const expectedExpiry = new Date('2025-03-16T12:00:00Z');
      expect(refreshTokenExpiresAt.getTime()).toBe(expectedExpiry.getTime());
    });

    it('should throw REFRESH_TOKEN_EXPIRED on 401 response', async () => {
      const user = {
        id: 'user-1',
        username: 'testuser',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'),
        refreshToken: 'invalid-refresh',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () => 'Invalid refresh token',
      } as Response);

      await expect(refreshTokenIfNeeded(user)).rejects.toThrow('REFRESH_TOKEN_EXPIRED');

      // Mock again for second call
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () => 'Invalid refresh token',
      } as Response);

      await expect(refreshTokenIfNeeded(user)).rejects.toMatchObject({
        code: 'REFRESH_TOKEN_EXPIRED',
        userId: 'user-1',
        username: 'testuser',
      });
    });

    it('should throw REFRESH_TOKEN_EXPIRED when error text contains "invalid"', async () => {
      const user = {
        id: 'user-1',
        username: 'testuser',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'),
        refreshToken: 'invalid-refresh',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => 'invalid_grant: refresh token is invalid',
      } as Response);

      await expect(refreshTokenIfNeeded(user)).rejects.toThrow('REFRESH_TOKEN_EXPIRED');
    });

    it('should throw REFRESH_TOKEN_EXPIRED when error text contains "expired"', async () => {
      const user = {
        id: 'user-1',
        username: 'testuser',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'),
        refreshToken: 'expired-refresh',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => 'Token has expired',
      } as Response);

      await expect(refreshTokenIfNeeded(user)).rejects.toThrow('REFRESH_TOKEN_EXPIRED');
    });

    it('should throw generic error for other API failures', async () => {
      const user = {
        id: 'user-1',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'),
        refreshToken: 'refresh-token',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'Internal server error',
      } as Response);

      await expect(refreshTokenIfNeeded(user)).rejects.toThrow(
        'Failed to refresh DeviantArt token'
      );
    });

    it('should include client credentials in token refresh request', async () => {
      const user = {
        id: 'user-1',
        accessToken: 'old-token',
        tokenExpiresAt: new Date('2025-01-15T12:03:00Z'),
        refreshToken: 'refresh-token',
        refreshTokenExpiresAt: new Date('2025-03-15T12:00:00Z'),
      } as User;

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: 'new-token',
          refresh_token: 'new-refresh',
          expires_in: 3600,
        }),
      } as Response);

      mockPrisma.user.update.mockResolvedValueOnce(user as User);

      await refreshTokenIfNeeded(user);

      const fetchCall = mockFetch.mock.calls[0];
      const body = fetchCall[1]?.body as URLSearchParams;

      expect(body.get('grant_type')).toBe('refresh_token');
      expect(body.get('refresh_token')).toBe('refresh-token');
      // Client ID and secret are from process.env, can't verify exact values
      expect(body.has('client_id')).toBe(true);
      expect(body.has('client_secret')).toBe(true);
    });
  });
});
