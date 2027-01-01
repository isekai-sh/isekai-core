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
import { CacheStats } from '../lib/cache-stats.js';
import { RedisClientManager } from '../lib/redis-client.js';
import { RedisCache } from '../lib/redis-cache.js';
import { requireAdmin } from '../middleware/auth.js';

const router = Router();

// The cache holds data of every account
router.use(requireAdmin);

/**
 * GET /cache/stats - Get detailed cache statistics
 * Returns comprehensive cache performance metrics
 */
router.get('/stats', async (req, res) => {
  try {
    const stats = CacheStats.getDetailedStats();

    res.json({
      timestamp: new Date().toISOString(),
      uptime: Math.floor(stats.uptime / 1000),
      startTime: stats.startTime.toISOString(),
      redis: {
        available: RedisClientManager.isAvailable(),
        status: RedisClientManager.getStatus(),
        latency: await RedisClientManager.getLatency(),
      },
      overall: {
        ...stats.overall,
        hitRate: `${(stats.overall.hitRate * 100).toFixed(2)}%`,
      },
      byNamespace: Object.entries(stats.byNamespace).reduce(
        (acc, [namespace, metrics]) => {
          acc[namespace] = {
            ...metrics,
            hitRate: `${(metrics.hitRate * 100).toFixed(2)}%`,
          };
          return acc;
        },
        {} as Record<string, any>
      ),
      coalescedRequests: stats.coalescedRequests,
    });
  } catch (error) {
    console.error('Cache stats error:', error);
    res.status(500).json({ error: 'Failed to fetch cache statistics' });
  }
});

/**
 * POST /cache/reset - Reset cache statistics
 * Admin endpoint to reset all cache metrics
 */
router.post('/reset', (req, res) => {
  try {
    CacheStats.reset();
    res.json({
      success: true,
      message: 'Cache statistics reset successfully',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Cache reset error:', error);
    res.status(500).json({ error: 'Failed to reset cache statistics' });
  }
});

/**
 * POST /cache/invalidate - Invalidate cache by pattern
 * Admin endpoint to manually invalidate cache entries
 *
 * Body: { pattern: string }
 * Example: { pattern: "isekai:v1:browse:user:123:*" }
 */
router.post('/invalidate', async (req, res) => {
  try {
    const { pattern } = req.body;

    if (!pattern || typeof pattern !== 'string') {
      return res.status(400).json({ error: 'Pattern is required' });
    }
    // Redis also holds the logins and the jobs that publish
    if (!/^(isekai|browse):/.test(pattern)) {
      return res.status(400).json({ error: 'Only keys of the cache: isekai:... or browse:...' });
    }

    const deletedCount = await RedisCache.invalidate(pattern);

    res.json({
      success: true,
      deletedCount,
      pattern,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Cache invalidate error:', error);
    res.status(500).json({ error: 'Failed to invalidate cache' });
  }
});

/**
 * GET /cache/summary - Log cache summary to console and return
 * Admin endpoint for quick overview
 */
router.get('/summary', (req, res) => {
  try {
    CacheStats.logSummary();
    const stats = CacheStats.getDetailedStats();

    res.json({
      timestamp: new Date().toISOString(),
      summary: {
        hitRate: `${(stats.overall.hitRate * 100).toFixed(2)}%`,
        totalRequests: stats.overall.totalRequests,
        hits: stats.overall.hits,
        misses: stats.overall.misses,
        staleServes: stats.overall.staleServes,
        rateLimitErrors: stats.overall.rateLimitErrors,
        coalescedRequests: stats.coalescedRequests,
        uptime: `${Math.floor(stats.uptime / 1000)}s`,
      },
    });
  } catch (error) {
    console.error('Cache summary error:', error);
    res.status(500).json({ error: 'Failed to fetch cache summary' });
  }
});

export { router as cacheRouter };
