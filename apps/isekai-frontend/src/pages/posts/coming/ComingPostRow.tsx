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

import type { ReactNode } from 'react';
import type { ComingPost, PostRow } from '@isekai/shared/api';
import { PostRowView } from '@/components/shared/PostRowView';
import { StateText } from '@/components/shared/StateText';
import { TimeText } from '@/components/shared/TimeText';
import { useCounts } from '@/hooks/useCounts';
import { useNow } from '@/hooks/useNow';
import { timeOf } from './days';

/** Who chose the time */
function plannerText({ by }: PostRow): string {
  if (by?.type === 'automation') return `Planned by ${by.name}`;
  if (by?.type === 'agent') return `Planned by agent ${by.name}`;
  return 'Planned by you';
}

/** A post with a time. Its note says more only if it does not go out as planned. */
export function ComingPostRow({
  item,
  timeForm = 'clock',
  ...row
}: {
  item: ComingPost;
  timeForm?: 'clock' | 'day';
  actions?: ReactNode;
  selected?: boolean;
  onOpen(): void;
  onToggle?(event: { shiftKey: boolean }): void;
}) {
  const now = useNow();
  const { post } = item;
  const at = timeOf(item);
  const delay = post.expectedAt ? 0 : minutesBetween(post.goesOutAt, post.goesOutBy);
  const pause = useCounts().data?.paused;
  const isHeld =
    post.state === 'scheduled' && Boolean(post.expectedAt || (pause && pause.until === null));
  const isOrdinary = post.state === 'scheduled' && new Date(at) > now;
  return (
    <PostRowView
      post={post}
      time={<TimeText at={at} form={timeForm} lateByUpTo={delay} />}
      note={
        isHeld ? (
          <>
            {pause && pause.until === null
              ? 'Waits until you resume posting.'
              : 'Waits while posting is paused.'}
            {post.expectedAt && post.goesOutAt && (
              <>
                {' '}
                It was for <TimeText at={post.goesOutAt} isInText />
              </>
            )}
          </>
        ) : isOrdinary ? (
          plannerText(post)
        ) : (
          <StateText post={post} />
        )
      }
      {...row}
    />
  );
}

function minutesBetween(from: string | null, to: string | null): number {
  if (!from || !to) return 0;
  return Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));
}
