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

import { useState } from 'react';
import type { PostRow, RefusedPost } from '@isekai/shared/api';
import { spreadDay, spreadPosts } from '@isekai/shared/spread';
import { RefusedList } from '@/components/shared/RefusedList';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePostActions } from '@/hooks/usePostActions';
import {
  formatServerDateTime,
  fromInputValues,
  serverTimeZone,
  serverZoneName,
  toInputValues,
} from '@/lib/timezone';
import { useAccount } from '@/stores/session';

interface ScheduleWindowProps {
  posts: PostRow[];
  mode: 'schedule' | 'change';
  onClose(): void;
}

const inOneHour = () => toInputValues(new Date(Date.now() + 60 * 60_000));

/** One post: its minute. Several: all at once, or some a day. */
export function ScheduleWindow({ posts, mode, onClose }: ScheduleWindowProps) {
  const { username } = useAccount();
  const { schedule, isBusy } = usePostActions();
  const start = posts.length === 1 && posts[0].goesOutAt;
  const [when, setWhen] = useState(() => (start ? toInputValues(new Date(start)) : inOneHour()));
  const [perDay, setPerDay] = useState(0);
  const [refused, setRefused] = useState<RefusedPost[]>([]);

  const from = when.date && when.time ? fromInputValues(when.date, when.time) : null;
  const isPast = from !== null && from.getTime() <= Date.now();
  const spread = spreadDay(perDay).map(({ time }) => time);
  const times =
    from === null
      ? []
      : perDay > 0
        ? spreadPosts(posts.length, spread, [], from, [], serverTimeZone())
        : posts.map(() => from);
  const number = posts.length === 1 ? '1 post' : `${posts.length} posts`;

  const save = async () => {
    const items = posts.map(({ id }, index) => ({ id, at: times[index].toISOString() }));
    const result = await schedule(items);
    if (result.refused.length === 0) onClose();
    else setRefused(result.refused);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isBusy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === 'change' ? 'Change the time of' : 'Schedule'} {number} for {username}
          </DialogTitle>
          <DialogDescription>Times in {serverZoneName()}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Input
            type="date"
            aria-label="Day"
            value={when.date}
            onChange={(event) => setWhen({ ...when, date: event.target.value })}
            className="w-44"
          />
          <Input
            type="time"
            aria-label="Time"
            value={when.time}
            onChange={(event) => setWhen({ ...when, time: event.target.value })}
            className="w-32"
          />
        </div>
        {posts.length > 1 && (
          <div className="space-y-1">
            <Label htmlFor="posts-a-day">Posts a day, or 0 for all at once</Label>
            <Input
              id="posts-a-day"
              type="number"
              min={0}
              max={24}
              value={perDay}
              onChange={(event) =>
                setPerDay(Math.min(24, Math.max(0, Math.trunc(Number(event.target.value)))))
              }
              className="w-32"
            />
          </div>
        )}
        {isPast ? (
          <p role="alert" className="text-sm">
            This time has passed. Choose a later one, or use Publish now.
          </p>
        ) : (
          times.length > 1 && (
            <p className="text-sm">
              First: {formatServerDateTime(times[0])}. Last:{' '}
              {formatServerDateTime(times[times.length - 1])}.
            </p>
          )
        )}
        <RefusedList refused={refused} onClose={() => setRefused([])} />
        <DialogFooter>
          <Button variant="outline" disabled={isBusy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={isBusy || isPast || times.length < posts.length}
            onClick={() => void save()}
          >
            {mode === 'change' ? 'Change time' : `Schedule ${number}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
