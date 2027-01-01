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
import { pausePosting, previewPause, resumePosting } from '../lib/pause.js';

/** The contract is in packages/shared/src/api/coming-up.ts. */
const router = Router();

const timeSchema = z.string().datetime({ offset: true, message: 'Use a full date and time.' });
const toDate = (text: string | null) => (text ? new Date(text) : null);

/** Without `until`: what resuming right now would do. */
router.get('/', async (req, res) => {
  const { until = null } = z.object({ until: timeSchema.optional() }).parse(req.query);
  res.json(await previewPause(req.user!.id, toDate(until)));
});

router.put('/', async (req, res) => {
  const { until } = z.object({ until: timeSchema.nullable() }).parse(req.body);
  res.json(await pausePosting(req.user!.id, toDate(until)));
});

router.delete('/', async (req, res) => {
  res.json(await resumePosting(req.user!.id));
});

export { router as pauseRouter };
