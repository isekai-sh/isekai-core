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
import { useQueryClient } from '@tanstack/react-query';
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
import { pause } from '@/lib/api/home';
import { refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { fromInputValues, serverZoneName } from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import { notify } from './notify';

/** Stops everything that goes out by itself, until a time or until somebody resumes. */
export function PauseDialog({ onClose }: { onClose(): void }) {
  const { username } = useAccount();
  const queryClient = useQueryClient();
  const [date, setDate] = useState('');
  const [time, setTime] = useState('09:00');
  const [error, setError] = useState<string | null>(null);

  const save = async (until: string | null) => {
    try {
      await pause.set({ until });
      await refreshPosts(queryClient);
      notify(`Posting from ${username} is paused`);
      onClose();
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pause posting</DialogTitle>
          <DialogDescription>
            Nothing goes out from {username}. Posts with a time wait, and automations skip their
            times. Sales go on. A post that is being sent right now still finishes.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            aria-label="Until day"
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="w-44"
          />
          <Input
            type="time"
            aria-label="Until time"
            value={time}
            onChange={(event) => setTime(event.target.value)}
            className="w-32"
          />
          <span className="text-sm text-muted-foreground">{serverZoneName()}</span>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => void save(null)}>
            Pause until I resume
          </Button>
          <Button
            disabled={!date || !time}
            onClick={() => void save(fromInputValues(date, time).toISOString())}
          >
            Pause until then
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
