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
import { toZoned } from '@isekai/shared/schedule';
import { serverTimeZone } from '@isekai/shared/env';
import { comingUp } from '../lib/forecast.js';

/** The contract is in packages/shared/src/api/coming-up.ts. */
const router = Router();

const querySchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a day such as 2027-01-31.')
    .optional(),
  days: z.coerce.number().int().min(1).max(31).default(14),
});

function today(): string {
  const { year, month, day } = toZoned(new Date(), serverTimeZone());
  return [year, month, day].map((part) => String(part).padStart(2, '0')).join('-');
}

router.get('/', async (req, res) => {
  const { from = today(), days } = querySchema.parse(req.query);
  res.json(await comingUp(req.user!.id, { from, days }));
});

export { router as comingUpRouter };
