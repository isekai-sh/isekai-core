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
import { AgentRequestState } from '../db/index.js';
import { getRequestRow, listRequests } from '../lib/agent-request-rows.js';
import { approveRequest, countWaitingRequests, refuseRequest } from '../lib/agent-requests.js';

/**
 * What agents ask the signed-in artist for. Mounted behind the session only: no key of any kind
 * can answer a request.
 */
const router = Router();

const listSchema = z.object({
  state: z.nativeEnum(AgentRequestState).optional(),
  cursor: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(48),
});

router.get('/', async (req, res) => {
  const { state, cursor, limit } = listSchema.parse(req.query);
  res.json(await listRequests(req.user!, { state, cursor, limit: limit! }));
});

// For the navigation
router.get('/count', async (req, res) => {
  res.json({ waiting: await countWaitingRequests(req.user!) });
});

router.post('/:id/approve', async (req, res) => {
  await approveRequest(req.user!, req.params.id);
  res.json(await getRequestRow(req.params.id));
});

router.post('/:id/refuse', async (req, res) => {
  await refuseRequest(req.user!, req.params.id);
  res.json(await getRequestRow(req.params.id));
});

export { router as agentRequestsRouter };
