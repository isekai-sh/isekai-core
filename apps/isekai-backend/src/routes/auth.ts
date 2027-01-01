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

import { Router, type Request } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../db/index.js';
import { authMiddleware } from '../middleware/auth.js';
import { logger } from '../lib/logger.js';
import { env } from '../lib/env.js';

const router = Router();

const DEVIANTART_AUTH_URL = 'https://www.deviantart.com/oauth2/authorize';
const DEVIANTART_TOKEN_URL = 'https://www.deviantart.com/oauth2/token';
const DEVIANTART_API_URL = 'https://www.deviantart.com/api/v1/oauth2';

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});

function buildAuthorizationUrl(req: Request): string {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  req.session.oauthState = state;
  req.session.oauthCodeVerifier = verifier;

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.DEVIANTART_CLIENT_ID!,
    redirect_uri: process.env.DEVIANTART_REDIRECT_URI!,
    scope: 'user browse stash publish note message gallery',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${DEVIANTART_AUTH_URL}?${params}`;
}

function validOAuthState(expected: string | undefined, received: unknown): received is string {
  if (!expected || typeof received !== 'string') return false;
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);
  return (
    expectedBuffer.length === receivedBuffer.length &&
    timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}

/** Without the saved state the login would fail only after the visit to DeviantArt. */
async function saveSession(req: Request): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });
}

// Redirect to DeviantArt OAuth
router.get('/deviantart', async (req, res) => {
  delete req.session.oauthReauthUserId;
  const url = buildAuthorizationUrl(req);
  await saveSession(req);
  res.redirect(url);
});

// OAuth callback
router.get('/deviantart/callback', async (req, res) => {
  const { code, error, state } = req.query;

  if (error) {
    logger.error('OAuth error received from DeviantArt', { error });
    return res.redirect(`${process.env.FRONTEND_URL}/callback?error=${error}`);
  }

  if (!code || typeof code !== 'string') {
    logger.warn('OAuth callback missing authorization code');
    return res.redirect(`${process.env.FRONTEND_URL}/callback?error=missing_code`);
  }

  if (!validOAuthState(req.session.oauthState, state) || !req.session.oauthCodeVerifier) {
    logger.warn('OAuth callback rejected due to invalid state');
    return res.redirect(`${process.env.FRONTEND_URL}/callback?error=invalid_state`);
  }

  const codeVerifier = req.session.oauthCodeVerifier;
  const reauthUserId = req.session.oauthReauthUserId;
  delete req.session.oauthState;
  delete req.session.oauthCodeVerifier;
  delete req.session.oauthReauthUserId;

  try {
    // Exchange code for tokens
    const tokenResponse = await fetch(DEVIANTART_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: process.env.DEVIANTART_CLIENT_ID!,
        client_secret: process.env.DEVIANTART_CLIENT_SECRET!,
        redirect_uri: process.env.DEVIANTART_REDIRECT_URI!,
        code,
        code_verifier: codeVerifier,
      }),
    });

    if (!tokenResponse.ok) {
      throw new Error('Failed to exchange code for token');
    }

    const tokenData = tokenResponseSchema.parse(await tokenResponse.json());
    const { access_token, refresh_token, expires_in } = tokenData;

    // Fetch user info
    const userResponse = await fetch(`${DEVIANTART_API_URL}/user/whoami`, {
      headers: { Authorization: `Bearer ${access_token}` },
    });

    if (!userResponse.ok) {
      const errorText = await userResponse.text();
      logger.error('DeviantArt user info fetch failed', {
        status: userResponse.status,
        errorText,
      });
      if (
        errorText.includes('api_threshold') ||
        errorText.includes('rate limit') ||
        userResponse.status === 429
      ) {
        throw new Error(
          'DeviantArt API rate limit reached. Please wait a few minutes and try logging in again.'
        );
      }
      throw new Error('Failed to fetch user info');
    }

    const userData = await userResponse.json();
    const tokenExpiresAt = new Date(Date.now() + expires_in * 1000);
    const refreshTokenExpiresAt = new Date(
      Date.now() + env.REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000
    );

    // Check if this is a new or existing user
    const existingUser = await prisma.user.findUnique({
      where: { deviantartId: userData.userid },
    });

    if (reauthUserId && existingUser?.id !== reauthUserId) {
      logger.warn('OAuth reconnect used a different DeviantArt account', {
        expectedUserId: reauthUserId,
        receivedUsername: userData.username,
      });
      return res.redirect(`${process.env.FRONTEND_URL}/callback?error=wrong_account`);
    }

    // Check instance user for admin system
    const existingInstanceUser = await prisma.instanceUser.findUnique({
      where: { daUserId: userData.userid },
    });

    // For new users: check account limits and team invite settings
    if (!existingUser) {
      // Check account limit (0 = unlimited)
      if (env.MAX_DA_ACCOUNTS > 0) {
        const currentAccountCount = await prisma.user.count();
        if (currentAccountCount >= env.MAX_DA_ACCOUNTS) {
          logger.warn('Account limit reached', {
            limit: env.MAX_DA_ACCOUNTS,
            current: currentAccountCount,
            attemptedUser: userData.username,
          });
          return res.redirect(`${env.FRONTEND_URL}/callback?error=account_limit_reached`);
        }
      }
    }

    // For new instance users: check team invite settings
    if (!existingInstanceUser) {
      const [instanceUserCount, instanceSettings] = await Promise.all([
        prisma.instanceUser.count(),
        prisma.instanceSettings.findUnique({ where: { id: 'singleton' } }),
      ]);
      const isFirstUser = instanceUserCount === 0;

      // DB setting overrides env var when set
      const teamInvitesEnabled = instanceSettings?.teamInvitesEnabled ?? env.TEAM_INVITES_ENABLED;

      // Only allow new users if team invites enabled or this is the first user
      if (!isFirstUser && !teamInvitesEnabled) {
        logger.warn('Team invites disabled, rejecting new user', {
          username: userData.username,
        });
        return res.redirect(`${env.FRONTEND_URL}/callback?error=team_invites_disabled`);
      }
    }

    // Upsert user (DA account)
    let userId: string;

    if (existingUser) {
      await prisma.user.update({
        where: { id: existingUser.id },
        data: {
          username: userData.username,
          avatarUrl: userData.usericon,
          accessToken: access_token,
          refreshToken: refresh_token,
          tokenExpiresAt,
          refreshTokenExpiresAt,
          lastRefreshTokenRefresh: null,
          deviantArtAuthState: 'active',
          credentialVersion: { increment: 1 },
          lastTokenValidatedAt: new Date(),
          lastRefreshAttemptAt: null,
          authFailureCode: null,
          authFailureAt: null,
          refreshLeaseOwner: null,
          refreshLeaseExpiresAt: null,
          updatedAt: new Date(),
        },
      });
      userId = existingUser.id;
    } else {
      const newUser = await prisma.user.create({
        data: {
          deviantartId: userData.userid,
          username: userData.username,
          avatarUrl: userData.usericon,
          accessToken: access_token,
          refreshToken: refresh_token,
          tokenExpiresAt,
          refreshTokenExpiresAt,
          lastTokenValidatedAt: new Date(),
        },
      });
      userId = newUser.id;
    }

    // Upsert instance user (for admin system)
    let instanceUserRole: string;

    if (existingInstanceUser) {
      // Update last login
      await prisma.instanceUser.update({
        where: { id: existingInstanceUser.id },
        data: { lastLoginAt: new Date() },
      });
      instanceUserRole = existingInstanceUser.role;
    } else {
      // Create new instance user
      const instanceUserCount = await prisma.instanceUser.count();
      const isFirstUser = instanceUserCount === 0;

      const newInstanceUser = await prisma.instanceUser.create({
        data: {
          daUserId: userData.userid,
          daUsername: userData.username,
          daAvatar: userData.usericon,
          role: isFirstUser ? 'admin' : 'member',
          lastLoginAt: new Date(),
        },
      });
      instanceUserRole = newInstanceUser.role;

      logger.info('New instance user created', {
        username: userData.username,
        role: instanceUserRole,
        isFirstUser,
      });
    }

    // Set session
    req.session.userId = userId;
    req.session.instanceUserRole = instanceUserRole;

    // Resume any scheduled work preserved during an authorization incident.
    // Queue failures are logged and left for the publisher's recovery loop.
    if (existingUser?.deviantArtAuthState === 'reauth_required') {
      const { scheduleDeviation } = await import('../queues/deviation-publisher.js');
      const scheduled = await prisma.deviation.findMany({
        where: { userId, status: 'scheduled' },
        select: {
          id: true,
          userId: true,
          uploadMode: true,
          actualPublishAt: true,
          scheduledAt: true,
        },
      });
      for (const deviation of scheduled) {
        try {
          await scheduleDeviation(
            deviation.id,
            deviation.userId,
            deviation.actualPublishAt || deviation.scheduledAt || new Date(),
            deviation.uploadMode
          );
        } catch (queueError) {
          logger.error('Failed to resume scheduled deviation after OAuth reconnect', {
            deviationId: deviation.id,
            error: queueError instanceof Error ? queueError.message : String(queueError),
          });
        }
      }
    }

    // Save session before redirecting (critical for preventing race conditions)
    req.session.save((err) => {
      if (err) {
        logger.error('Session save failed during OAuth callback', {
          error: err.message,
          stack: err.stack,
        });
        return res.redirect(`${process.env.FRONTEND_URL}/callback?error=session_failed`);
      }
      res.redirect(`${process.env.FRONTEND_URL}/callback`);
    });
  } catch (error) {
    logger.error('OAuth callback error', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    res.redirect(`${process.env.FRONTEND_URL}/callback?error=oauth_failed`);
  }
});

// Get current user
router.get('/me', authMiddleware, async (req, res) => {
  const user = req.user!;
  const now = new Date();
  const daysUntilTokenExpiry = Math.floor(
    (user.refreshTokenExpiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
  );

  // Get instance user role
  const instanceUser = await prisma.instanceUser.findUnique({
    where: { daUserId: user.deviantartId },
  });

  res.json({
    id: user.id,
    deviantartId: user.deviantartId,
    username: user.username,
    avatarUrl: user.avatarUrl,
    email: user.email,
    createdAt: user.createdAt.toISOString(),
    // Instance role
    instanceRole: instanceUser?.role || 'member',
    isAdmin: instanceUser?.role === 'admin',
    // Token status
    tokenStatus: {
      isValid: user.deviantArtAuthState === 'active' && user.refreshTokenExpiresAt > now,
      expiresAt: user.refreshTokenExpiresAt.toISOString(),
      daysUntilExpiry: Math.max(0, daysUntilTokenExpiry),
      needsReauth:
        user.deviantArtAuthState === 'reauth_required' || user.refreshTokenExpiresAt <= now,
      state: user.deviantArtAuthState,
      lastValidatedAt: user.lastTokenValidatedAt?.toISOString() || null,
      failureCode: user.authFailureCode,
    },
  });
});

// Get token status
router.get('/token-status', authMiddleware, (req, res) => {
  const user = req.user!;
  const now = new Date();
  const daysUntilExpiry = Math.floor(
    (user.refreshTokenExpiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
  );

  const isValid = user.deviantArtAuthState === 'active' && user.refreshTokenExpiresAt > now;
  const isExpiringSoon = daysUntilExpiry <= 14;
  const needsReauth = !isValid;

  res.json({
    isValid,
    isExpiringSoon,
    needsReauth,
    expiresAt: user.refreshTokenExpiresAt.toISOString(),
    daysUntilExpiry: Math.max(0, daysUntilExpiry),
    state: user.deviantArtAuthState,
    lastValidatedAt: user.lastTokenValidatedAt?.toISOString() || null,
    failureCode: user.authFailureCode,
  });
});

// Trigger manual re-authentication
router.post('/reauth', authMiddleware, async (req, res) => {
  req.session.oauthReauthUserId = req.user!.id;
  const authUrl = buildAuthorizationUrl(req);
  await saveSession(req);
  res.json({ authUrl });
});

// Logout
router.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) {
      logger.error('Session destroy failed during logout', {
        error: err.message,
        stack: err.stack,
      });
      // The session still works, so this must not look like a logout
      return next(err);
    }
    res.clearCookie('connect.sid');
    res.json({ success: true });
  });
});

export { router as authRouter };
