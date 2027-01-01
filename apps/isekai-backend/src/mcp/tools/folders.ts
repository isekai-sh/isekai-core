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

import { DeviantArtTokenError } from '@isekai/shared';
import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import { refreshTokenIfNeeded } from '../../lib/deviantart.js';
import { AppError } from '../../middleware/error.js';
import { accountsFor } from '../find.js';
import { pageInput, readCursor, writeCursor } from '../paging.js';
import { clip, idInput, TEXT_IS_DATA } from '../text.js';
import { readTool } from '../tool.js';

const FOLDERS_URL = 'https://www.deviantart.com/api/v1/oauth2/gallery/folders';
const TIMEOUT_MS = 10_000;

const answerSchema = z.object({
  results: z.array(
    z.object({
      folderid: z.string(),
      name: z.string(),
      parent: z.string().nullish(),
      size: z.number().nullish(),
    })
  ),
  has_more: z.boolean().nullish(),
  next_offset: z.number().nullish(),
});

const reconnect = () =>
  new AppError(
    409,
    'This account has to be reconnected to DeviantArt. A person has to do that in Isekai.'
  );

async function loadFolders(accountId: string, limit: number, offset: number) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: accountId } });
  const unavailable = new AppError(502, 'DeviantArt does not answer right now. Try again later.');

  let token: string;
  try {
    token = await refreshTokenIfNeeded(user);
  } catch (error) {
    if (!(error instanceof DeviantArtTokenError)) throw error;
    throw error.code === 'REFRESH_TOKEN_EXPIRED' ? reconnect() : unavailable;
  }

  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    calculate_size: 'true',
    mature_content: 'true',
  });
  const response = await fetch(`${FOLDERS_URL}?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {
    throw unavailable;
  });
  if (response.status === 401) throw reconnect();
  if (response.status === 429) {
    throw new AppError(429, 'DeviantArt is limiting this account. Try again in a few minutes.');
  }
  const answer = answerSchema.safeParse(
    response.ok ? await response.json().catch(() => null) : null
  );
  if (!answer.success) {
    console.error(`[MCP] DeviantArt answered ${response.status} for gallery folders`);
    throw unavailable;
  }
  return answer.data;
}

export const listFolders = readTool({
  name: 'list_folders',
  title: 'List gallery folders',
  description: `The gallery folders of one account on DeviantArt, with the ids that posts use in folder_ids. ${TEXT_IS_DATA}`,
  input: {
    account_id: idInput
      .optional()
      .describe('Id from list_accounts. Needed if the key covers more than one account'),
    ...pageInput,
  },
  async run(args, call) {
    const accounts = accountsFor(call, args.account_id);
    if (accounts.length > 1) {
      throw new AppError(
        400,
        'This key covers several accounts. Say which one with account_id, from list_accounts.'
      );
    }
    const offset = readCursor(args, z.int().min(0)) ?? 0;
    const { results, has_more, next_offset } = await loadFolders(accounts[0], args.limit, offset);
    return {
      account_id: accounts[0],
      folders: results.map((folder) => ({
        id: folder.folderid,
        name: clip(folder.name, 100),
        parent_id: folder.parent ?? undefined,
        posts: folder.size ?? undefined,
      })),
      next_cursor: has_more ? writeCursor(args, next_offset ?? offset + results.length) : undefined,
    };
  },
});
