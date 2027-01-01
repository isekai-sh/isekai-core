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

import type { Automation, AutomationRunReason, Prisma } from '@prisma/client';
import { formatDateTime } from '../schedule.js';
import { helperState } from '../subscriptions/helper.js';
import { OPEN_JOB, STOPPED_JOB } from '../subscriptions/jobs.js';
import { REASON_TEXT, skipReason } from './runs.js';

/** Why a run did not do all it should. The text is shown in History. */
export interface RunProblem {
  code: AutomationRunReason;
  text: string;
}

const images = (count: number) => (count === 1 ? '1 image' : `${count} images`);

/** Look for the true reason right after a run. Null if there is nothing to explain. */
export async function explainShortage(
  db: Prisma.TransactionClient,
  automation: Pick<Automation, 'id' | 'userId' | 'kind'>,
  run: { wanted: number; taken: number; now: Date; timeZone: string; failure?: unknown }
): Promise<RunProblem | null> {
  const { wanted, taken, now, timeZone } = run;
  const isShort = taken < wanted;
  const account = await db.user.findUniqueOrThrow({
    where: { id: automation.userId },
    select: { postingPausedAt: true, deviantArtAuthState: true, helperLastSeenAt: true },
  });
  if (isShort) {
    const skipped = skipReason(account);
    if (skipped) return { code: skipped, text: REASON_TEXT[skipped] };
    if (run.failure) {
      return { code: 'other', text: 'Something went wrong in Isekai while it took the images.' };
    }
  }

  const left =
    taken === 0
      ? 'No Ready images were left.'
      : `Only ${taken} Ready ${taken === 1 ? 'image was' : 'images were'} left.`;
  if (automation.kind === 'publishing') {
    if (!isShort) return null;
    const copies = await db.deviation.count({
      where: {
        userId: automation.userId,
        status: 'draft',
        stashItemId: { not: null },
        subscriptionQueues: { none: { OR: [OPEN_JOB, STOPPED_JOB] } },
      },
    });
    const note = ` ${images(copies)} private on DeviantArt can only go to subscribers, or out by hand.`;
    return { code: 'no_images', text: copies > 0 ? left + note : left };
  }

  const { state, lastSeenAt } = helperState(account.helperLastSeenAt, now);
  const isSilent = state === 'silent' || state === 'never';
  const seen = lastSeenAt
    ? `was last seen ${formatDateTime(new Date(lastSeenAt), timeZone, now)}`
    : 'has never connected';
  if (!isShort) {
    return isSilent
      ? { code: 'helper_silent', text: `Waits for your browser helper, which ${seen}.` }
      : null;
  }

  const ofThis = (job: Prisma.SubscriptionQueueWhereInput) =>
    db.deviation.count({
      where: {
        userId: automation.userId,
        status: { not: 'published' },
        subscriptionQueues: { some: { automationId: automation.id, ...job } },
      },
    });
  const [open, stopped] = await Promise.all([ofThis(OPEN_JOB), ofThis(STOPPED_JOB)]);
  const waiting = open - taken;
  if (waiting > 0) {
    const wait = `${left} ${images(waiting)} from earlier runs still ${waiting === 1 ? 'waits' : 'wait'} for your browser helper`;
    return isSilent
      ? { code: 'helper_silent', text: `${wait}, which ${seen}.` }
      : { code: 'waiting_for_check', text: `${wait}.` };
  }
  const failed = ` ${images(stopped)} from earlier runs failed and ${stopped === 1 ? 'waits' : 'wait'} for you.`;
  return { code: 'no_images', text: stopped > 0 ? left + failed : left };
}
