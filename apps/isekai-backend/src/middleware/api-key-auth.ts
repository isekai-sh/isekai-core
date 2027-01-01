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

import { Request, Response, NextFunction } from 'express';
import { reportDatabaseOutage } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import { hashApiKey, isValidApiKeyFormat } from '../lib/api-key-utils.js';
import { comfyUIBadKeyLimiter } from './rate-limit.js';

// Extend Express Request type for API key auth
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      apiKeyAuth?: {
        apiKeyId: string;
        userId: string;
      };
    }
  }
}

// A rejected request counts against its IP; past the limit the answer becomes 429.
function rejectKey(req: Request, res: Response, message: string) {
  return comfyUIBadKeyLimiter(req, res, () => {
    res.status(401).json({ error: 'Unauthorized', message });
  });
}

export async function apiKeyAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  // Extract Bearer token from Authorization header
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return rejectKey(req, res, 'API key required. Use: Authorization: Bearer isk_...');
  }

  const apiKey = authHeader.substring(7); // Remove "Bearer "

  // Validate format
  if (!isValidApiKeyFormat(apiKey)) {
    return rejectKey(req, res, 'Invalid API key format');
  }

  try {
    // Hash the key and lookup in database
    const keyHash = hashApiKey(apiKey);

    const apiKeyRecord = await prisma.apiKey.findFirst({
      where: {
        keyHash,
        revokedAt: null, // Only active keys
      },
      include: {
        user: true,
      },
    });

    if (!apiKeyRecord || !apiKeyRecord.user) {
      return rejectKey(req, res, 'Invalid or revoked API key');
    }

    // Update last used timestamp (async, don't await)
    prisma.apiKey
      .update({
        where: { id: apiKeyRecord.id },
        data: { lastUsedAt: new Date() },
      })
      .catch((err) => console.error('Failed to update lastUsedAt:', err));

    // Attach user to request (same as session auth)
    req.user = apiKeyRecord.user;
    req.apiKeyAuth = {
      apiKeyId: apiKeyRecord.id,
      userId: apiKeyRecord.userId,
    };

    next();
  } catch (error) {
    if (reportDatabaseOutage(error)) return next(error);
    console.error('API key auth error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}
