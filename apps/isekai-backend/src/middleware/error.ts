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
import { isRedisUnavailable } from '@isekai/shared/redis';
import { reportDatabaseOutage } from '@isekai/shared/service';
import { ZodError } from 'zod';
import { describeValidationError } from '../lib/validation-error.js';

export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public upgradeRequired?: boolean
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** Something the request needs is down. Trying the same request again later works. */
export class ServiceUnavailableError extends AppError {
  constructor() {
    super(503, 'Isekai cannot reach a service it needs right now. Please try again in a minute.');
    this.name = 'Service Unavailable';
  }
}

const RETRY_AFTER_SECONDS = '10';

export function errorHandler(
  error: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): unknown {
  // The connection logs an outage itself, once instead of for every request
  const isOutage = isRedisUnavailable(error) || reportDatabaseOutage(error);
  const err = isOutage ? new ServiceUnavailableError() : error;
  if (!(err instanceof ServiceUnavailableError)) console.error('Error:', err);

  // Too late for an answer, for example when the session could not be saved after it
  if (res.headersSent) {
    if (!res.writableEnded) res.destroy();
    return;
  }
  if (err instanceof ServiceUnavailableError) res.set('Retry-After', RETRY_AFTER_SECONDS);

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: err.name,
      message: err.message,
      upgradeRequired: err.upgradeRequired,
    });
  }

  // Request input that fails its schema. Data from other services is parsed where it is read.
  if (err instanceof ZodError) {
    const { message, fields } = describeValidationError(err);
    return res.status(400).json({ error: 'Validation Error', message, fields });
  }

  return res.status(500).json({
    error: 'Internal Server Error',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Something went wrong',
  });
}
