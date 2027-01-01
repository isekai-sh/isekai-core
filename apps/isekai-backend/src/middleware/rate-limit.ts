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
import RedisStore from 'rate-limit-redis';
import { RedisClientManager } from '../lib/redis-client.js';

/** Counts in Redis. Without it these requests get a 503, like the queue they add jobs to. */
function createRedisStore(prefix: string): RedisStore {
  const store = new RedisStore({
    sendCommand: (...args: [string, ...(string | Buffer | number)[]]) =>
      RedisClientManager.getConnection().call(...args) as any,
    prefix,
  });
  // The store loads its scripts right away. If Redis is not there yet, it loads them again with
  // the first request, but the failed first try would end the process.
  for (const script of [store.incrementScriptSha, store.getScriptSha]) {
    Promise.resolve(script).catch(() => {});
  }
  return store;
}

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
  message: {
    error: 'Too Many Requests',
    message: 'Too many requests without a valid agent key. Try again later.',
  },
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

// Schedule/publish rate limit - 50 operations per minute
export const scheduleRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    // Use user ID if authenticated, otherwise don't set a custom key (will use default IP handling)
    return req.user?.id;
  },
  store: createRedisStore('rl:schedule:'),
  message: tooMany('Too many scheduling requests. Try again in a minute.'),
  skip: () => envFlag('DISABLE_RATE_LIMIT', false),
});

// Batch operations rate limit - 30 operations per 5 minutes
export const batchRateLimit = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    // Use user ID if authenticated, otherwise don't set a custom key (will use default IP handling)
    return req.user?.id;
  },
  store: createRedisStore('rl:batch:'),
  message: tooMany('Too many batch requests. Try again in a few minutes.'),
  skip: () => envFlag('DISABLE_RATE_LIMIT', false),
});
