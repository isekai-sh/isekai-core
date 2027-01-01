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

/** Whether the browser helper of an account is running. */
import { helperState } from '@isekai/shared';
import type { HelperState } from '@isekai/shared/api';
import { prisma } from '../db/index.js';

export { helperState };

const SAVE_EVERY_MS = 60_000;

export async function getHelperState(userId: string): Promise<HelperState> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { helperLastSeenAt: true },
  });
  return helperState(user?.helperLastSeenAt ?? null);
}

/**
 * Save that the helper asked for something, at most once a minute. Call it for requests to the
 * sale and subscription queues that came with an upload key: only the helper sends those.
 */
export async function noteHelperSeen(userId: string): Promise<void> {
  const now = new Date();
  await prisma.user.updateMany({
    where: {
      id: userId,
      OR: [
        { helperLastSeenAt: null },
        { helperLastSeenAt: { lt: new Date(now.getTime() - SAVE_EVERY_MS) } },
      ],
    },
    data: { helperLastSeenAt: now },
  });
}
