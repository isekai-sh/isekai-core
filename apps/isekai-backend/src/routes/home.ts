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
import type { Home, HomePart } from '@isekai/shared/api';
import { serverTimeZone } from '@isekai/shared/env';
import { startOfDay, toZoned } from '@isekai/shared/schedule';
import { logFailure } from '@isekai/shared/service';
import { prisma } from '../db/index.js';
import { nextComingItems } from '../lib/forecast.js';
import { needsYou } from '../lib/needs-you.js';
import { findPostRows, tabWhere } from '../lib/post-row.js';

const DAY_MS = 24 * 60 * 60_000;
const COMING_UP = 5;
const WENT_OUT = 12;
const WEEK = 7;

async function wentOut(userId: string): Promise<Home['wentOut']> {
  const where = {
    AND: [tabWhere(userId, 'published'), { publishedAt: { gte: new Date(Date.now() - DAY_MS) } }],
  };
  const [total, posts] = await Promise.all([
    prisma.deviation.count({ where }),
    findPostRows(userId, {
      where,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: WENT_OUT,
    }),
  ]);
  return { total, posts };
}

/** Today and the 6 days before it, in server time. */
async function week(userId: string): Promise<Home['week']> {
  const now = new Date();
  const timeZone = serverTimeZone();
  return Promise.all(
    Array.from({ length: WEEK }, async (_, index) => {
      const from = startOfDay(now, timeZone, index + 1 - WEEK);
      const to = startOfDay(now, timeZone, index + 2 - WEEK);
      const { year, month, day } = toZoned(from, timeZone);
      const count = await prisma.deviation.count({
        where: { AND: [tabWhere(userId, 'published'), { publishedAt: { gte: from, lt: to } }] },
      });
      return {
        day: [year, month, day].map((part) => String(part).padStart(2, '0')).join('-'),
        count,
      };
    })
  );
}

async function hasPosts(userId: string): Promise<boolean> {
  return (await prisma.deviation.findFirst({ where: { userId }, select: { id: true } })) !== null;
}

const router = Router();

/** Every part by itself: one that fails must not take the others with it. */
router.get('/', async (req, res) => {
  const userId = req.user!.id;
  const missing: HomePart[] = [];
  const load = async <T>(parts: HomePart[], part: Promise<T>): Promise<T | null> => {
    try {
      return await part;
    } catch (error) {
      missing.push(...parts);
      logFailure(`[Home] Could not load ${parts.join(' and ')}:`, error);
      return null;
    }
  };

  const [needs, next, out, days, anyPost] = await Promise.all([
    load(['needsYou'], needsYou(userId)),
    load(['comingUp', 'lasts'], nextComingItems(userId, COMING_UP)),
    load(['wentOut'], wentOut(userId)),
    load(['week'], week(userId)),
    load([], hasPosts(userId)),
  ]);
  if (needs && !needs.isComplete) missing.push('needsYou');

  res.json({
    needsYou: needs?.items ?? [],
    comingUp: next?.items ?? null,
    lasts: next?.lasts ?? null,
    wentOut: out,
    week: days,
    isNew: anyPost === false,
    missing,
  } satisfies Home);
});

export { router as homeRouter };
