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
import { DeviantArtTokenError } from '@isekai/shared';
import { isRedisUnavailable } from '@isekai/shared/redis';
import { reportDatabaseOutage } from '@isekai/shared/service';
import type { ApiErrorCode, AutomationRow, PostDetail } from '@isekai/shared/api';
import { ZodError } from 'zod';
import { describeValidationError } from '../lib/validation-error.js';

/** What goes into the answer next to `error` and `message`. */
export interface ErrorDetails {
  code?: ApiErrorCode;
  /** What is wrong, by the path of the field */
  fields?: Record<string, string>;
  /** With `other_account` */
  accountId?: string;
  /** With `changed`: the current version */
  post?: PostDetail;
  automation?: AutomationRow;
  /** Sent as Retry-After */
  retryAfterSeconds?: number;
  upgradeRequired?: boolean;
}

export class AppError extends Error {
  readonly details: ErrorDetails;

  constructor(
    public statusCode: number,
    message: string,
    details: ErrorDetails | boolean = {}
  ) {
    super(message);
    this.name = 'AppError';
    this.details = typeof details === 'boolean' ? { upgradeRequired: details } : details;
  }

  get code(): ApiErrorCode | undefined {
    return this.details.code;
  }

  get upgradeRequired(): boolean | undefined {
    return this.details.upgradeRequired;
  }
}

const RETRY_AFTER_SECONDS = 10;

/** Something the request needs is down. Trying the same request again later works. */
export class ServiceUnavailableError extends AppError {
  constructor() {
    super(503, 'Isekai cannot reach a service it needs right now. Please try again in a minute.', {
      code: 'unavailable',
      retryAfterSeconds: RETRY_AFTER_SECONDS,
    });
    this.name = 'Service Unavailable';
  }
}

/** What a login that DeviantArt refused, or did not answer, means for the person who waits. */
function ofDeviantArt(error: DeviantArtTokenError): AppError {
  return error.code === 'REFRESH_TOKEN_EXPIRED'
    ? new AppError(409, 'DeviantArt has to be connected again. Press Reconnect, then try again.', {
        code: 'reconnect_needed',
      })
    : new AppError(502, 'DeviantArt did not answer. Try again in a minute.');
}

export function errorHandler(
  error: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): unknown {
  // The connection logs an outage itself, once instead of for every request
  const isOutage = isRedisUnavailable(error) || reportDatabaseOutage(error);
  const err = isOutage
    ? new ServiceUnavailableError()
    : error instanceof DeviantArtTokenError
      ? ofDeviantArt(error)
      : error;
  if (err instanceof AppError && err.statusCode < 500) {
    // An answer to the person, such as being signed out, and no fault of the server
    console.warn(`${err.statusCode} ${req.method} ${req.baseUrl}${req.path}: ${err.message}`);
  } else if (!(err instanceof ServiceUnavailableError)) {
    console.error('Error:', error);
  }

  // Too late for an answer, for example when the session could not be saved after it
  if (res.headersSent) {
    if (!res.writableEnded) res.destroy();
    return;
  }

  if (err instanceof AppError) {
    const { retryAfterSeconds, ...details } = err.details;
    if (retryAfterSeconds) res.set('Retry-After', String(retryAfterSeconds));
    return res.status(err.statusCode).json({ error: err.name, message: err.message, ...details });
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
