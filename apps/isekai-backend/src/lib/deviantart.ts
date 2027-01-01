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

import { prisma } from '../db/index.js';
import type { User } from '../db/index.js';
import { getDeviantArtAccessToken } from '@isekai/shared';
import { logger } from './logger.js';
import { env } from './env.js';

export async function refreshTokenIfNeeded(user: User): Promise<string> {
  return getDeviantArtAccessToken(user.id, {
    prisma,
    clientId: process.env.DEVIANTART_CLIENT_ID!,
    clientSecret: process.env.DEVIANTART_CLIENT_SECRET!,
    refreshTokenExpiryDays: env.REFRESH_TOKEN_EXPIRY_DAYS,
    logger,
  });
}

export interface RefreshTokenStatus {
  isValid: boolean;
  isExpiringSoon: boolean;
  expiresAt: Date;
  daysUntilExpiry: number;
}

export function getRefreshTokenStatus(user: User): RefreshTokenStatus {
  const now = new Date();
  const expiresAt = user.refreshTokenExpiresAt;
  const daysUntilExpiry = Math.floor((expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  return {
    isValid: expiresAt > now,
    isExpiringSoon: daysUntilExpiry <= 14, // Warning threshold
    expiresAt,
    daysUntilExpiry,
  };
}
