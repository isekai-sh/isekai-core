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

import { isRedisUnavailable } from '../redis.js';
import { reportDatabaseOutage } from './outage.js';

/**
 * Log that some work failed, with the error. Not if PostgreSQL or Redis is down: that is logged
 * once, and the work would repeat it with a stack trace until the connection is back.
 */
export function logFailure(message: string, error: unknown): void {
  if (isRedisUnavailable(error) || reportDatabaseOutage(error)) return;
  console.error(message, error);
}
