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
 * The one place that turns a post of the database into the post that people see. Lists, counts,
 * agents and Home all use it, so a post has the same state everywhere.
 */
import type { PostDetail, PostRow, PostState, Tab } from '@isekai/shared/api';
import type { Prisma } from '../db/index.js';
import { notBuilt } from './not-built.js';

/** What a row needs from the database. */
export const postRowSelect = {
  id: true,
  userId: true,
  title: true,
  status: true,
} as const satisfies Prisma.DeviationSelect;
export type PostRecord = Prisma.DeviationGetPayload<{ select: typeof postRowSelect }>;

export function postState(_post: PostRecord): PostState {
  return notBuilt('The state of a post');
}

/** The posts of a tab. The same rule as `postState`, for the database. */
export function tabWhere(_userId: string, _tab: Tab): Prisma.DeviationWhereInput {
  return notBuilt('The filter of a tab');
}

/** The rows of these posts of the account, in the order of the ids. Others are left out. */
export async function postRowsByIds(_userId: string, _ids: readonly string[]): Promise<PostRow[]> {
  return notBuilt('Rows of posts');
}

/** For pages that choose posts themselves, such as Home and History. */
export async function findPostRows(
  _userId: string,
  _query: Pick<Prisma.DeviationFindManyArgs, 'where' | 'orderBy' | 'take'>
): Promise<PostRow[]> {
  return notBuilt('Rows of posts');
}

/** Throws a 404 for a post that is not of the account. */
export async function postDetail(_userId: string, _id: string): Promise<PostDetail> {
  return notBuilt('The details of a post');
}
