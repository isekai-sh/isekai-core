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
import type { HelperState } from '@isekai/shared/api';
import { prisma } from '../db/index.js';
import { notBuilt } from './not-built.js';

const MINUTE = 60_000;
const CONNECTED_MS = 15 * MINUTE;
const AWAY_MS = 24 * 60 * MINUTE;

export function helperState(lastSeenAt: Date | null, now = new Date()): HelperState {
  if (!lastSeenAt) return { state: 'never', lastSeenAt: null };
  const age = now.getTime() - lastSeenAt.getTime();
  return {
    state: age <= CONNECTED_MS ? 'connected' : age <= AWAY_MS ? 'away' : 'silent',
    lastSeenAt: lastSeenAt.toISOString(),
  };
}

export async function getHelperState(userId: string): Promise<HelperState> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { helperLastSeenAt: true },
  });
  return helperState(user?.helperLastSeenAt ?? null);
}

/** Save that the helper asked for something, at most once a minute. */
export async function noteHelperSeen(_userId: string): Promise<void> {
  return notBuilt('Saving when the browser helper was seen');
}
