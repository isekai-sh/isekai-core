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
import type { User } from '../db/index.js';
import { refreshTokenIfNeeded } from '../lib/deviantart.js';
import { AppError } from '../middleware/error.js';

const router = Router();

const DEVIANTART_API_URL = 'https://www.deviantart.com/api/v1/oauth2';
const TIMEOUT_MS = 10_000;
const MOVE_DELAY_MS = 200;
/** The most DeviantArt gives at once */
const FOLDER_PAGE = 50;
const CONTENT_PAGE = 24;

// A body can be read only once, and DeviantArt does not always answer with JSON.
async function readErrorReason(response: Response, fallback: string): Promise<string> {
  const body = await response.text();
  try {
    const data = JSON.parse(body);
    return data.error_description || data.error || fallback;
  } catch {
    // A page of a proxy says nothing to the artist
    return body && !body.trimStart().startsWith('<') ? body.slice(0, 200) : fallback;
  }
}

/**
 * What DeviantArt refused, as an answer of this server. A 401 of DeviantArt is not a 401 here:
 * that would tell the app that the artist is signed out.
 */
async function refusal(response: Response): Promise<AppError> {
  const reason = await readErrorReason(response, 'DeviantArt did not do it');
  const { status } = response;
  console.error('DeviantArt folder request failed:', { status, reason });
  if (status === 429) {
    return new AppError(429, 'DeviantArt is asking to slow down. Try again in a few minutes.', {
      code: 'limit',
      retryAfterSeconds: 60,
    });
  }
  if (status === 401 || status === 403) {
    return new AppError(
      502,
      'DeviantArt did not accept the sign-in of this account. Reconnect it in Settings.'
    );
  }
  return new AppError(status >= 500 ? 502 : status, reason);
}

/** One request to DeviantArt. With `form` it is a POST. */
async function deviantArt(
  token: string,
  path: string,
  { params, form }: { params?: Record<string, string>; form?: URLSearchParams } = {}
): Promise<any> {
  const query = params ? `?${new URLSearchParams(params)}` : '';
  let response: Response;
  try {
    response = await fetch(`${DEVIANTART_API_URL}${path}${query}`, {
      method: form ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(form && { 'Content-Type': 'application/x-www-form-urlencoded' }),
      },
      ...(form && { body: form.toString() }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    console.error('DeviantArt could not be reached:', error);
    throw new AppError(502, 'DeviantArt did not answer. Try again in a minute.');
  }
  if (!response.ok) throw await refusal(response);
  return response.json();
}

const call = async (user: User, path: string, options?: Parameters<typeof deviantArt>[2]) =>
  deviantArt(await refreshTokenIfNeeded(user), path, options);

const pageNumber = (value: unknown, fallback: number, min: number, max: number) => {
  const number = parseInt(String(value ?? ''), 10);
  return Number.isNaN(number) ? fallback : Math.min(Math.max(number, min), max);
};

const folderParams = (offset: number, extra: boolean) => ({
  limit: String(FOLDER_PAGE),
  offset: String(offset),
  mature_content: 'true',
  calculate_size: String(extra),
  ext_preload: String(extra),
});

// GET /galleries/all - One page of folders
router.get('/all', async (req, res) => {
  const data = await call(req.user!, '/gallery/folders', {
    params: {
      ...folderParams(pageNumber(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER), true),
      limit: String(pageNumber(req.query.limit, 24, 1, FOLDER_PAGE)),
    },
  });
  res.json({
    galleries: data.results || [],
    hasMore: data.has_more,
    nextOffset: data.next_offset,
  });
});

// GET /galleries/:folderId - What is in a folder, newest first
router.get('/:folderId', async (req, res) => {
  const data = await call(req.user!, `/gallery/${encodeURIComponent(req.params.folderId)}`, {
    params: {
      limit: String(pageNumber(req.query.limit, CONTENT_PAGE, 1, CONTENT_PAGE)),
      offset: String(pageNumber(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER)),
      mode: 'newest',
      mature_content: 'true',
    },
  });
  res.json({ results: data.results || [], hasMore: data.has_more, nextOffset: data.next_offset });
});

const name = z.string().trim().min(1, 'Give the folder a name').max(50, 'At most 50 characters');

const createFolderSchema = z.object({
  folder: name,
  parent: z.string().optional(),
  description: z.string().optional(),
});

router.post('/folders/create', async (req, res) => {
  const data = createFolderSchema.parse(req.body);
  const form = new URLSearchParams({ folder: data.folder });
  if (data.parent) form.append('parent', data.parent);
  if (data.description) form.append('description', data.description);
  res.status(201).json(await call(req.user!, '/gallery/folders/create', { form }));
});

const orderSchema = z.object({ folderids: z.array(z.string()).min(1) });

// PATCH /galleries/folders/order - DeviantArt moves one folder per request
router.patch('/folders/order', async (req, res) => {
  const { folderids } = orderSchema.parse(req.body);
  const token = await refreshTokenIfNeeded(req.user!);

  const current: string[] = [];
  for (let offset = 0, more = true; more; ) {
    const page = await deviantArt(token, '/gallery/folders', {
      params: folderParams(offset, false),
    });
    current.push(...page.results.map((folder: { folderid: string }) => folder.folderid));
    more = page.has_more && page.next_offset > offset;
    offset = page.next_offset;
  }

  // The named folders take their places in the given order. Others stay where they are.
  const wanted = folderids.filter((id) => current.includes(id));
  const named = new Set(wanted);
  let next = 0;
  const target = current.map((id) => (named.has(id) ? wanted[next++] : id));

  // A move shifts the folders behind it, so each one is compared with what is there by then
  const moves: { folderid: string; position: number }[] = [];
  target.forEach((folderid, position) => {
    if (current[position] === folderid) return;
    current.splice(current.indexOf(folderid), 1);
    current.splice(position, 0, folderid);
    moves.push({ folderid, position });
  });

  for (const [index, { folderid, position }] of moves.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, MOVE_DELAY_MS));
    try {
      await deviantArt(token, '/gallery/folders/update_order', {
        form: new URLSearchParams({ folderid, position: String(position) }),
      });
    } catch (error) {
      if (!(error instanceof AppError) || index === 0) throw error;
      throw new AppError(
        error.statusCode,
        `Only part of the new order was saved (${index} of ${moves.length} moves). ${error.message}`,
        error.details
      );
    }
  }

  res.json(
    moves.length === 0
      ? { success: true, updated: 0, message: 'No changes needed' }
      : { success: true, updated: moves.length }
  );
});

const updateFolderSchema = z.object({
  foldername: name.optional(),
  // Empty clears it
  description: z.string().optional(),
});

router.patch('/folders/:folderId', async (req, res) => {
  const data = updateFolderSchema.parse(req.body);
  const form = new URLSearchParams({ folderid: req.params.folderId });
  if (data.foldername !== undefined) form.append('foldername', data.foldername);
  if (data.description !== undefined) form.append('description', data.description);
  res.json(await call(req.user!, '/gallery/folders/update', { form }));
});

router.delete('/folders/:folderId', async (req, res) => {
  const path = `/gallery/folders/remove/${encodeURIComponent(req.params.folderId)}`;
  res.json(await call(req.user!, path, { form: new URLSearchParams() }));
});

export { router as galleriesRouter };
