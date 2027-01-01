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
import { MAX_PAGE_SIZE, PAGE_SIZE } from '@isekai/shared/api';
import { z } from 'zod';
import { getRun, listRuns } from '../lib/run-history.js';

/** The contract is in packages/shared/src/api/history.ts. */
const router = Router();

const querySchema = z.object({
  automation: z.string().max(100).optional(),
  problems: z
    .enum(['1', 'true', '0', 'false'])
    .optional()
    .transform((value) => value === '1' || value === 'true'),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(PAGE_SIZE),
});

router.get('/', async (req, res) => {
  const { limit = PAGE_SIZE, ...query } = querySchema.parse(req.query);
  res.json(await listRuns(req.user!.id, { ...query, limit }));
});

router.get('/:id', async (req, res) => {
  res.json(await getRun(req.user!.id, req.params.id));
});

export { router as historyRouter };
