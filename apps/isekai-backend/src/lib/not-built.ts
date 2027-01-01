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
import { AppError } from '../middleware/error.js';

/**
 * For contracts that a later package of this release fills. Nothing may use this in a release,
 * and the last package deletes this file.
 */
export function notBuilt(what: string): never {
  throw new AppError(501, `${what} is not built yet.`, { code: 'not_built' });
}

export function notBuiltRouter(what: string): Router {
  const router = Router();
  router.use(() => notBuilt(what));
  return router;
}
