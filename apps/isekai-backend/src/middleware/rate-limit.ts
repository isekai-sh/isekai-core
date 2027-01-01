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

import { envFlag } from '@isekai/shared/env';
import rateLimit from 'express-rate-limit';
import { RedisClientManager } from '../lib/redis-client.js';
import { AppError } from './error.js';

/** The same shape as every other error of the API. */
const tooMany = (message: string) => ({ error: 'Too Many Requests', message });

const UPLOAD_WINDOW_MS = 15 * 60 * 1000;

// ComfyUI uploads per API key. One ComfyUI server can serve many artists from one address, so
// the address is not used here. Must run after apiKeyAuthMiddleware.
export const comfyUIUploadLimiter = rateLimit({
  windowMs: UPLOAD_WINDOW_MS,
  // Read per request; lib/env.ts validates the value at startup.
  limit: () => Number(process.env.COMFYUI_UPLOAD_RATE_LIMIT) || 1000,
  keyGenerator: (req) => req.apiKeyAuth!.apiKeyId,
  message: tooMany('Upload limit reached for this API key. Try again later.'),
  standardHeaders: true,
  legacyHeaders: false,
});

// Requests with a missing or wrong API key, per IP. Only rejected requests are counted, so
// other artists behind the same address can keep uploading with their own keys.
export const comfyUIBadKeyLimiter = rateLimit({
  windowMs: UPLOAD_WINDOW_MS,
  limit: 100,
  message: tooMany('Too many requests with an invalid API key. Try again later.'),
  standardHeaders: true,
  legacyHeaders: false,
});

// Requests to the MCP endpoint without a valid agent key, per IP. Only those are counted.
export const agentBadKeyLimiter = rateLimit({
  windowMs: UPLOAD_WINDOW_MS,
  limit: 30,
  message: tooMany('Too many requests without a valid agent key. Try again later.'),
  standardHeaders: true,
  legacyHeaders: false,
});

// API key creation rate limit - 10 keys per hour
export const apiKeyCreationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  message: tooMany('Too many new API keys. Try again in an hour.'),
  standardHeaders: true,
  legacyHeaders: false,
});

const POSTS_PER_MINUTE = 600;
const MINUTE_MS = 60 * 1000;

/** Adds the posts if they fit. Otherwise returns how long the minute still lasts. */
const ADD_POSTS = `
  local used = redis.call('INCRBY', KEYS[1], ARGV[1])
  if redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[3]) end
  if used <= tonumber(ARGV[2]) then return 0 end
  redis.call('DECRBY', KEYS[1], ARGV[1])
  return math.max(1, redis.call('PTTL', KEYS[1]))`;

/**
 * The limit for people who send posts to DeviantArt or give them a time: by account and by the
 * number of posts, so a selection of 500 fits. A request that does not fit changes nothing.
 * Agents have the limits of their key. Without Redis this is a 503, like the queue behind it.
 */
export async function limitPosts(userId: string, posts = 1): Promise<void> {
  if (posts === 0 || envFlag('DISABLE_RATE_LIMIT', false)) return;
  const waitMs = Number(
    await RedisClientManager.getConnection().eval(
      ADD_POSTS,
      1,
      `limit:posts:${userId}`,
      posts,
      POSTS_PER_MINUTE,
      MINUTE_MS
    )
  );
  if (waitMs === 0) return;
  const seconds = Math.ceil(waitMs / 1000);
  throw new AppError(
    429,
    `That is more than ${POSTS_PER_MINUTE} posts in a minute. Try again in ${seconds} seconds.`,
    { code: 'limit', retryAfterSeconds: seconds }
  );
}
