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

import { randomUUID } from 'node:crypto';
import type { PrismaClient, User } from '@prisma/client';

const TOKEN_URL = 'https://www.deviantart.com/oauth2/token';
const DEFAULT_REFRESH_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_LEASE_MS = 60 * 1000;
const DEFAULT_WAIT_MS = 30 * 1000;

export interface TokenManagerLogger {
  info(message: string, context?: Record<string, unknown>): void;
  warn?(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface DeviantArtTokenManagerOptions {
  prisma: PrismaClient;
  clientId: string;
  clientSecret: string;
  refreshTokenExpiryDays?: number;
  refreshWindowMs?: number;
  leaseMs?: number;
  waitMs?: number;
  fetchImpl?: typeof fetch;
  logger?: TokenManagerLogger;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

interface ProviderErrorBody {
  error?: string;
  error_description?: string;
}

export class DeviantArtTokenError extends Error {
  code: string;
  status?: number;
  userId?: string;
  username?: string;
  retryAfter?: string;

  constructor(code: string, message: string, details: Partial<DeviantArtTokenError> = {}) {
    super(message);
    this.name = 'DeviantArtTokenError';
    this.code = code;
    Object.assign(this, details);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenError(
  code: string,
  message: string,
  user: Pick<User, 'id' | 'username'>,
  details: Partial<DeviantArtTokenError> = {}
): DeviantArtTokenError {
  return new DeviantArtTokenError(code, message, {
    userId: user.id,
    username: user.username,
    ...details,
  });
}

function isValidTokenResponse(value: unknown): value is TokenResponse {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<TokenResponse>;
  return (
    typeof candidate.access_token === 'string' &&
    candidate.access_token.length > 0 &&
    typeof candidate.refresh_token === 'string' &&
    candidate.refresh_token.length > 0 &&
    typeof candidate.expires_in === 'number' &&
    Number.isFinite(candidate.expires_in) &&
    candidate.expires_in > 0
  );
}

function isInvalidRefreshCredential(body: ProviderErrorBody): boolean {
  const code = body.error?.toLowerCase() || '';
  const description = body.error_description?.toLowerCase() || '';
  return (
    code === 'invalid_grant' ||
    ((code === 'invalid_request' || code === 'unauthorized') &&
      description.includes('refresh_token') &&
      (description.includes('invalid') || description.includes('expired')))
  );
}

async function markReauthorizationRequired(
  options: DeviantArtTokenManagerOptions,
  user: User,
  failureCode: string,
  leaseOwner?: string
): Promise<boolean> {
  const result = await options.prisma.user.updateMany({
    where: {
      id: user.id,
      credentialVersion: user.credentialVersion,
      ...(leaseOwner ? { refreshLeaseOwner: leaseOwner } : {}),
    },
    data: {
      deviantArtAuthState: 'reauth_required',
      authFailureCode: failureCode,
      authFailureAt: new Date(),
      refreshLeaseOwner: null,
      refreshLeaseExpiresAt: null,
    },
  });
  return result.count === 1;
}

async function releaseLease(
  prisma: PrismaClient,
  userId: string,
  leaseOwner: string
): Promise<void> {
  await prisma.user.updateMany({
    where: { id: userId, refreshLeaseOwner: leaseOwner },
    data: { refreshLeaseOwner: null, refreshLeaseExpiresAt: null },
  });
}

/**
 * Return a usable DeviantArt access token, refreshing it exactly once per
 * account across all application processes when it approaches expiry.
 */
export async function getDeviantArtAccessToken(
  userId: string,
  options: DeviantArtTokenManagerOptions
): Promise<string> {
  const refreshWindowMs = options.refreshWindowMs ?? DEFAULT_REFRESH_WINDOW_MS;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const logger = options.logger;
  const deadline = Date.now() + waitMs;

  while (Date.now() <= deadline) {
    const user = await options.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new DeviantArtTokenError('USER_NOT_FOUND', 'DeviantArt account was not found', {
        userId,
      });
    }

    if (user.deviantArtAuthState === 'reauth_required') {
      throw tokenError(
        'REFRESH_TOKEN_EXPIRED',
        'REFRESH_TOKEN_EXPIRED: DeviantArt authorization must be reconnected.',
        user
      );
    }

    const now = new Date();
    if (user.refreshTokenExpiresAt <= now) {
      const marked = await markReauthorizationRequired(
        options,
        user,
        'refresh_token_expired_locally'
      );
      if (!marked) continue;
      throw tokenError(
        'REFRESH_TOKEN_EXPIRED',
        'REFRESH_TOKEN_EXPIRED: DeviantArt refresh token has expired.',
        user
      );
    }

    if (user.tokenExpiresAt.getTime() > Date.now() + refreshWindowMs) {
      return user.accessToken;
    }

    const leaseOwner = randomUUID();
    const leaseExpiresAt = new Date(Date.now() + leaseMs);
    const lease = await options.prisma.user.updateMany({
      where: {
        id: user.id,
        deviantArtAuthState: 'active',
        OR: [
          { refreshLeaseOwner: null },
          { refreshLeaseExpiresAt: null },
          { refreshLeaseExpiresAt: { lte: now } },
        ],
      },
      data: {
        refreshLeaseOwner: leaseOwner,
        refreshLeaseExpiresAt: leaseExpiresAt,
        lastRefreshAttemptAt: now,
      },
    });

    if (lease.count === 0) {
      await sleep(150 + Math.floor(Math.random() * 150));
      continue;
    }

    try {
      const leasedUser = await options.prisma.user.findUnique({ where: { id: user.id } });
      if (!leasedUser || leasedUser.refreshLeaseOwner !== leaseOwner) continue;

      if (leasedUser.tokenExpiresAt.getTime() > Date.now() + refreshWindowMs) {
        return leasedUser.accessToken;
      }

      logger?.info('Refreshing DeviantArt access token', { userId: leasedUser.id });

      let response: Response;
      try {
        response = await fetchImpl(TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: options.clientId,
            client_secret: options.clientSecret,
            refresh_token: leasedUser.refreshToken,
          }),
          signal: AbortSignal.timeout(Math.max(10_000, leaseMs - 5_000)),
        });
      } catch (error) {
        throw tokenError(
          'TOKEN_REFRESH_NETWORK_ERROR',
          `DeviantArt token refresh request failed: ${error instanceof Error ? error.message : 'network error'}`,
          leasedUser
        );
      }

      const responseText = await response.text();
      let responseBody: unknown = null;
      try {
        responseBody = responseText ? JSON.parse(responseText) : null;
      } catch {
        responseBody = null;
      }

      if (!response.ok) {
        const providerError = (responseBody || {}) as ProviderErrorBody;
        if (isInvalidRefreshCredential(providerError)) {
          const marked = await markReauthorizationRequired(
            options,
            leasedUser,
            providerError.error || 'invalid_refresh_token',
            leaseOwner
          );
          if (!marked) continue;
          throw tokenError(
            'REFRESH_TOKEN_EXPIRED',
            'REFRESH_TOKEN_EXPIRED: DeviantArt rejected the current refresh token.',
            leasedUser,
            { status: response.status }
          );
        }

        if (providerError.error === 'invalid_client') {
          throw tokenError(
            'DEVIANTART_CONFIG_ERROR',
            'DeviantArt rejected the application credentials.',
            leasedUser,
            { status: response.status }
          );
        }

        throw tokenError(
          response.status === 429 ? 'RATE_LIMITED' : 'TOKEN_REFRESH_FAILED',
          `DeviantArt token refresh failed with HTTP ${response.status}.`,
          leasedUser,
          {
            status: response.status,
            retryAfter: response.headers.get('Retry-After') || undefined,
          }
        );
      }

      if (!isValidTokenResponse(responseBody)) {
        throw tokenError(
          'TOKEN_RESPONSE_INVALID',
          'DeviantArt returned an incomplete token response; stored credentials were preserved.',
          leasedUser,
          { status: response.status }
        );
      }

      const refreshedAt = new Date();
      const saved = await options.prisma.user.updateMany({
        where: {
          id: leasedUser.id,
          credentialVersion: leasedUser.credentialVersion,
          refreshLeaseOwner: leaseOwner,
          deviantArtAuthState: 'active',
        },
        data: {
          accessToken: responseBody.access_token,
          refreshToken: responseBody.refresh_token,
          tokenExpiresAt: new Date(refreshedAt.getTime() + responseBody.expires_in * 1000),
          refreshTokenExpiresAt: new Date(
            refreshedAt.getTime() +
              (options.refreshTokenExpiryDays ?? 90) * 24 * 60 * 60 * 1000
          ),
          lastRefreshTokenRefresh: refreshedAt,
          lastTokenValidatedAt: refreshedAt,
          authFailureCode: null,
          authFailureAt: null,
          credentialVersion: { increment: 1 },
          refreshLeaseOwner: null,
          refreshLeaseExpiresAt: null,
        },
      });

      if (saved.count === 1) return responseBody.access_token;

      logger?.warn?.('Discarded stale DeviantArt refresh result', { userId: leasedUser.id });
    } finally {
      await releaseLease(options.prisma, userId, leaseOwner).catch((error) => {
        logger?.error('Failed to release DeviantArt refresh lease', {
          userId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  throw new DeviantArtTokenError(
    'TOKEN_REFRESH_BUSY',
    'Another request is refreshing this DeviantArt account; try again shortly.',
    { userId }
  );
}
