/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import express, { type ErrorRequestHandler, type Express } from 'express';

interface BodyParserError extends Error {
  body?: unknown;
  type?: string;
}

// ComfyUI API workflows may be up to 1 MiB after parsing. Allow room for the
// recipe envelope and human-readable whitespace while retaining the default
// 100 KiB limit for every other JSON endpoint.
export const generationJsonBodyParser = express.json({ limit: '2mb' });
export const defaultJsonBodyParser = express.json();
// A curation batch may name up to 5,000 ids, which is about 200 KB.
const curationBatchJsonBodyParser = express.json({ limit: '512kb' });

export const jsonBodyErrorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  const parserError = error as BodyParserError;

  if (parserError.type === 'entity.too.large') {
    res.status(413).json({
      error: 'Request body too large',
      message: 'The request is too large. Send fewer items and try again.',
    });
    return;
  }

  if (error instanceof SyntaxError && 'body' in parserError) {
    res.status(400).json({
      error: 'Invalid JSON',
      message: 'The request body is not valid JSON.',
    });
    return;
  }

  next(error);
};

/** Registers body parsing. The larger limits come first; a parsed body is not parsed again. */
export function applyJsonBodyParsers(app: Express): void {
  app.use('/api/generation', generationJsonBodyParser);
  app.use('/api/curation/batch-state', curationBatchJsonBodyParser);
  app.use(defaultJsonBodyParser);
  app.use(jsonBodyErrorHandler);
}
