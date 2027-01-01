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

import { Router, type Request } from 'express';
import type { Connections } from '@isekai/shared/api';
import { getHelperState } from '../lib/helper-state.js';
import { findPostRows } from '../lib/post-row.js';

/** The contract is in packages/shared/src/api/connections.ts. */
const router = Router();

/** Where this server was reached, which is what a tool on the same network can use too. */
function serverAddress(req: Request): string {
  const host = req.get('x-forwarded-host')?.split(',')[0].trim() || req.get('host');
  return `${req.protocol}://${host}`;
}

router.get('/', async (req, res) => {
  const userId = req.user!.id;
  const [helper, [image]] = await Promise.all([
    getHelperState(userId),
    // Only uploads with an upload key carry how they are to be reviewed
    findPostRows(userId, {
      where: { ingestSource: { in: ['manual_review', 'direct_to_draft'] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 1,
    }),
  ]);
  const answer: Connections = {
    uploadAddress: serverAddress(req),
    helper,
    lastImage: image ? { at: image.addedAt, post: image } : null,
  };
  res.json(answer);
});

export { router as connectionsRouter };
