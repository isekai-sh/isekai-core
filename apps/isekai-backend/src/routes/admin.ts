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

import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/index.js';
import { authMiddleware, requireAdmin } from '../middleware/auth.js';
import { logger } from '../lib/logger.js';
import { env } from '../lib/env.js';
import { countMayBeLivePosts, removeMember } from '../lib/user-cleanup.js';
import { AppError } from '../middleware/error.js';

const router = Router();

// All admin routes require authentication and admin role
router.use(authMiddleware);
router.use(requireAdmin);

// GET /api/admin/team - List all team members
router.get('/team', async (req, res) => {
  try {
    const [users, mayBeLive] = await Promise.all([
      prisma.instanceUser.findMany({ orderBy: { createdAt: 'asc' } }),
      countMayBeLivePosts(),
    ]);

    res.json({
      users: users.map((user) => ({
        id: user.id,
        daUserId: user.daUserId,
        daUsername: user.daUsername,
        daAvatar: user.daAvatar,
        role: user.role,
        createdAt: user.createdAt.toISOString(),
        lastLoginAt: user.lastLoginAt?.toISOString() || null,
        // Removing the member deletes the only original if one of these is not live
        mayBeLiveCount: mayBeLive.get(user.daUserId) ?? 0,
      })),
    });
  } catch (error) {
    logger.error('Failed to list team members', { error });
    res.status(500).json({ error: 'Failed to list team members' });
  }
});

// GET /api/admin/account-health - Provider-safe OAuth status for every account.
// Never return access tokens, refresh tokens, or token fingerprints.
router.get('/account-health', async (_req, res) => {
  try {
    const checkedAt = new Date();
    const users = await prisma.user.findMany({
      orderBy: { username: 'asc' },
      select: {
        id: true,
        username: true,
        avatarUrl: true,
        deviantArtAuthState: true,
        tokenExpiresAt: true,
        refreshTokenExpiresAt: true,
        lastTokenValidatedAt: true,
        lastRefreshTokenRefresh: true,
        lastRefreshAttemptAt: true,
        authFailureCode: true,
        authFailureAt: true,
        _count: {
          select: {
            deviations: { where: { status: 'scheduled' } },
            automations: { where: { enabled: true } },
          },
        },
      },
    });

    res.json({
      checkedAt: checkedAt.toISOString(),
      accounts: users.map((user) => ({
        id: user.id,
        username: user.username,
        avatarUrl: user.avatarUrl,
        state: user.deviantArtAuthState,
        needsReauth:
          user.deviantArtAuthState === 'reauth_required' || user.refreshTokenExpiresAt <= checkedAt,
        accessTokenExpiresAt: user.tokenExpiresAt.toISOString(),
        refreshTokenEstimatedExpiresAt: user.refreshTokenExpiresAt.toISOString(),
        lastValidatedAt: user.lastTokenValidatedAt?.toISOString() || null,
        lastSuccessfulRefreshAt: user.lastRefreshTokenRefresh?.toISOString() || null,
        lastRefreshAttemptAt: user.lastRefreshAttemptAt?.toISOString() || null,
        failureCode: user.authFailureCode,
        failureAt: user.authFailureAt?.toISOString() || null,
        scheduledCount: user._count.deviations,
        enabledAutomationCount: user._count.automations,
      })),
    });
  } catch (error) {
    logger.error('Failed to list DeviantArt account health', { error });
    res.status(500).json({ error: 'Failed to list account health' });
  }
});

// DELETE /api/admin/team/:id - Remove a team member with all their data. `mayBeLive=true` says
// that the admin was warned about posts that may already be live.
router.delete('/team/:id', async (req, res) => {
  try {
    const instanceUser = await prisma.instanceUser.findUnique({
      where: { id: req.params.id },
    });

    if (!instanceUser) {
      throw new AppError(404, 'User not found');
    }

    if (instanceUser.role === 'admin') {
      throw new AppError(400, 'An admin cannot be removed. Make them a member first.');
    }

    const cleanup = await removeMember(instanceUser, {
      isWarned: req.query.mayBeLive === 'true',
      sessionStore: req.sessionStore,
    });

    logger.info('Team member removed', {
      instanceUserId: req.params.id,
      daUsername: instanceUser.daUsername,
      removedBy: req.user!.id,
      cleanup,
    });

    res.json({
      success: true,
      message: 'Member removed and data cleaned up',
      cleanup: cleanup
        ? {
            jobsCancelled: cleanup.jobsCancelled,
            filesQueued: cleanup.filesQueued,
            cacheKeysDeleted: cleanup.cacheKeysDeleted,
          }
        : null,
    });
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ error: error.message, message: error.message });
    }
    logger.error('Failed to remove team member', {
      id: req.params.id,
      error: error instanceof Error ? error.message : String(error),
    });
    const message = 'Failed to remove team member. Try again.';
    res.status(500).json({ error: message, message });
  }
});

const roleSchema = z.object({ role: z.enum(['admin', 'member']) }).strict();

// PATCH /api/admin/team/:id - Make somebody an admin or a member. There is always an admin.
router.patch('/team/:id', async (req, res) => {
  const { role } = roleSchema.parse(req.body);
  const { id } = req.params;
  await prisma.$transaction(async (tx) => {
    // One change at a time, or two admins could take the role from each other at once
    await tx.$queryRaw`SELECT id FROM instance_users WHERE role = 'admin' ORDER BY id FOR UPDATE`;
    const admins = await tx.instanceUser.findMany({ where: { role: 'admin' } });
    // The check before this route can be older than the change of another admin
    if (!admins.some(({ daUserId }) => daUserId === req.user!.deviantartId)) {
      throw new AppError(403, 'Only an admin can do this.');
    }
    if (role === 'member' && admins.length === 1 && admins[0].id === id) {
      throw new AppError(409, 'This is the only admin. Make somebody else an admin first.');
    }
    const { count } = await tx.instanceUser.updateMany({ where: { id }, data: { role } });
    if (count === 0) throw new AppError(404, 'This person is not here any more.');
    if (role === 'member') {
      // Only admins may let a key publish without asking
      const { daUserId } = await tx.instanceUser.findUniqueOrThrow({ where: { id } });
      await tx.agentKey.updateMany({
        where: { creator: { deviantartId: daUserId }, publishNeedsApproval: false },
        data: { publishNeedsApproval: true },
      });
    }
  });
  logger.info('Role changed', { instanceUserId: id, role, changedBy: req.user!.id });
  res.json({ id, role });
});

// GET /api/admin/instance - Get instance info
router.get('/instance', async (req, res) => {
  try {
    const [instanceUserCount, daAccountCount, deviationCount, storageStats, settings] =
      await Promise.all([
        prisma.instanceUser.count(),
        prisma.user.count(),
        prisma.deviation.count(),
        prisma.deviationFile.aggregate({ _sum: { fileSize: true } }),
        prisma.instanceSettings.findUnique({ where: { id: 'singleton' } }),
      ]);

    // DB settings override env vars when set
    const teamInvitesEnabled = settings?.teamInvitesEnabled ?? env.TEAM_INVITES_ENABLED;

    res.json({
      instanceId: env.INSTANCE_ID || null,
      tier: env.MAX_DA_ACCOUNTS === 1 ? 'pro' : env.MAX_DA_ACCOUNTS > 1 ? 'agency' : 'self-hosted',
      limits: {
        maxDaAccounts: env.MAX_DA_ACCOUNTS,
        currentDaAccounts: daAccountCount,
        unlimited: env.MAX_DA_ACCOUNTS === 0,
      },
      stats: {
        teamMembers: instanceUserCount,
        deviations: deviationCount,
        storageUsedBytes: storageStats._sum.fileSize || 0,
      },
      settings: {
        teamInvitesEnabled,
        whitelabelEnabled: env.WHITELABEL_ENABLED,
      },
    });
  } catch (error) {
    logger.error('Failed to get instance info', { error });
    res.status(500).json({ error: 'Failed to get instance info' });
  }
});

// GET /api/admin/settings - Get instance settings
router.get('/settings', async (req, res) => {
  try {
    const settings = await prisma.instanceSettings.findUnique({
      where: { id: 'singleton' },
    });

    res.json({
      teamInvitesEnabled: settings?.teamInvitesEnabled ?? env.TEAM_INVITES_ENABLED,
    });
  } catch (error) {
    logger.error('Failed to get settings', { error });
    res.status(500).json({ error: 'Failed to get settings' });
  }
});

// PATCH /api/admin/settings - Update instance settings
router.patch('/settings', async (req, res) => {
  try {
    const { teamInvitesEnabled } = req.body;

    const settings = await prisma.instanceSettings.upsert({
      where: { id: 'singleton' },
      create: {
        id: 'singleton',
        teamInvitesEnabled: typeof teamInvitesEnabled === 'boolean' ? teamInvitesEnabled : null,
      },
      update: {
        teamInvitesEnabled: typeof teamInvitesEnabled === 'boolean' ? teamInvitesEnabled : null,
      },
    });

    logger.info('Instance settings updated', {
      teamInvitesEnabled: settings.teamInvitesEnabled,
      updatedBy: req.user!.id,
    });

    res.json({
      teamInvitesEnabled: settings.teamInvitesEnabled ?? env.TEAM_INVITES_ENABLED,
    });
  } catch (error) {
    logger.error('Failed to update settings', { error });
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

export { router as adminRouter };
