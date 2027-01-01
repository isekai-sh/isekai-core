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

import { Request, Response, NextFunction } from 'express';
import type { User } from '../db/index.js';
import { isInstanceAdmin } from '../lib/agent-access.js';
import { namedAccount } from '../lib/session-accounts.js';
import { AppError } from './error.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

/** Needs an account that is signed in in this browser and named in the X-Isekai-Account header. */
export async function authMiddleware(req: Request, _res: Response, next: NextFunction) {
  try {
    req.user = await namedAccount(req);
  } catch (error) {
    return next(error);
  }
  next();
}

/**
 * Needs an admin, after authMiddleware. The role is read for the named account every time: another
 * account of the same browser can have another one.
 */
export async function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!req.user || !(await isInstanceAdmin(req.user.deviantartId))) {
      throw new AppError(403, 'Only an admin can do this.');
    }
  } catch (error) {
    return next(error);
  }
  next();
}
