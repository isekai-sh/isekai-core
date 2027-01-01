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

/**
 * Lists in pages. A cursor holds the place of the last row, not a number of rows, so nothing is
 * skipped or repeated when posts are added or leave the list in between.
 */

import { createHash } from 'crypto';
import { z } from 'zod4';
import { AppError } from '../middleware/error.js';

const MAX_LIMIT = 50;

/** The arguments every list has. */
export const pageInput = {
  limit: z.int().min(1).max(MAX_LIMIT).default(25).describe('Rows per page'),
  cursor: z
    .string()
    .max(1000)
    .optional()
    .describe('next_cursor of the previous page. Keep all other arguments the same'),
};

interface PageArguments {
  limit?: number;
  cursor?: string;
}

/** A cursor only continues the list it came from, with the same filters and order. */
function fingerprint(args: PageArguments): string {
  const filters = JSON.stringify({ ...args, limit: undefined, cursor: undefined });
  return createHash('sha256').update(filters).digest('base64url').slice(0, 12);
}

/** Where the page starts, or undefined for the first one. */
export function readCursor<T extends z.ZodType>(
  args: PageArguments,
  place: T
): z.output<T> | undefined {
  if (args.cursor === undefined) return undefined;
  try {
    const [list, start] = JSON.parse(Buffer.from(args.cursor, 'base64url').toString());
    if (list !== fingerprint(args)) throw new Error('From another list');
    return place.parse(start);
  } catch {
    throw new AppError(
      400,
      'This cursor does not belong to this list. Use next_cursor as it was given with the same arguments, or start again without a cursor.'
    );
  }
}

export function writeCursor(args: PageArguments, place: unknown): string {
  return Buffer.from(JSON.stringify([fingerprint(args), place])).toString('base64url');
}

const placeSchema = {
  date: z.tuple([z.iso.datetime().transform((text) => new Date(text)), z.string().max(100)]),
  text: z.tuple([z.string().max(1000), z.string().max(100)]),
};

/**
 * A page of rows sorted by one field, with the id for rows that have the same value.
 *
 * @param query load `take` rows that match `where`, in the order of `orderBy`
 */
export async function loadPage<Field extends string, Row extends { id: string }>(
  args: PageArguments & { limit: number },
  { field, kind, direction }: { field: Field; kind: 'date' | 'text'; direction: 'asc' | 'desc' },
  query: (page: { where: object; orderBy: object[]; take: number }) => Promise<Row[]>
): Promise<{ rows: Row[]; next_cursor: string | undefined }> {
  const start = readCursor(args, placeSchema[kind]);
  const beyond = direction === 'asc' ? 'gt' : 'lt';
  const rows = await query({
    where: start
      ? {
          OR: [
            { [field]: { [beyond]: start[0] } },
            { [field]: start[0], id: { [beyond]: start[1] } },
          ],
        }
      : {},
    orderBy: [{ [field]: direction }, { id: direction }],
    take: args.limit + 1,
  });

  const page = rows.slice(0, args.limit);
  const last = page.at(-1) as (Row & Record<Field, unknown>) | undefined;
  const hasMore = rows.length > args.limit;
  return {
    rows: page,
    next_cursor: hasMore ? writeCursor(args, [last[field], last.id]) : undefined,
  };
}
