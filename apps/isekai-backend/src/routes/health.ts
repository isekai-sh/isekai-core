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
import { pingRedis } from '@isekai/shared/redis';
import { healthHandler, readyHandler } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import { RedisClientManager } from '../lib/redis-client.js';

const SERVICE = 'isekai-backend';

/** Both are public and mounted before the sessions, so they answer without Redis. */
const router = Router();

router.get('/health', healthHandler(SERVICE));

// The publisher and the media worker have their own. The API works without them.
router.get(
  '/ready',
  readyHandler(SERVICE, {
    database: () => prisma.$queryRaw`SELECT 1`,
    redis: () => pingRedis(RedisClientManager.getConnection()),
  })
);

export { router as healthRouter };
