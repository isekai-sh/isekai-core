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

import type { NextFunction, Request, Response } from 'express';
import { authenticateAgent, type Agent } from '../lib/agent-access.js';
import { agentBadKeyLimiter } from './rate-limit.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      agent?: Agent;
    }
  }
}

/** Signs an agent in with its key and sets `req.agent`. API keys and sessions do not work. */
export async function agentAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  const [, key] = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '') ?? [];
  const agent = key ? await authenticateAgent(key) : null;
  if (agent) {
    req.agent = agent;
    return next();
  }

  // The same answer for every reason. Only failures count against the address.
  return agentBadKeyLimiter(req, res, () => {
    res
      .status(401)
      .set('WWW-Authenticate', 'Bearer')
      .json({ error: 'Unauthorized', message: 'A valid Isekai agent key is required' });
  });
}
