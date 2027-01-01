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
// A description may have 60,000 characters, and an Undo brings back those of 100 posts.
const postsJsonBodyParser = express.json({ limit: '1mb' });
const undoEditJsonBodyParser = express.json({ limit: '10mb' });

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
  app.use('/api/posts/undo-edit', undoEditJsonBodyParser);
  app.use('/api/posts', postsJsonBodyParser);
  app.use(defaultJsonBodyParser);
  app.use(jsonBodyErrorHandler);
}
