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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useCounts } from '@/hooks/useCounts';
import { useNow } from '@/hooks/useNow';
import { pause } from '@/lib/api/home';
import { pauseKeys, refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import {
  formatServerDateTime,
  fromInputValues,
  fromServerClock,
  serverZoneName,
  toInputValues,
  toServerClock,
} from '@/lib/timezone';
import { useAccount } from '@/stores/session';
import { notify } from './notify';
import { TimeInput } from './TimeInput';

function tomorrowMorning() {
  const { year, month, day } = toServerClock(new Date());
  return toInputValues(fromServerClock({ year, month, day: day + 1, hour: 9, minute: 0 }));
}

/** Stops everything that goes out by itself, until a time or until somebody resumes. */
export function PauseDialog({ onClose }: { onClose(): void }) {
  const { username } = useAccount();
  const queryClient = useQueryClient();
  const paused = useCounts().data?.paused;
  const now = useNow();
  const [isOpen, setOpenEnd] = useState(paused ? paused.until === null : false);
  const [when, setWhen] = useState(() =>
    paused?.until ? toInputValues(new Date(paused.until)) : tomorrowMorning()
  );
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const until = when.date && when.time ? fromInputValues(when.date, when.time) : null;
  const isPast = until !== null && until <= now;
  const untilText = !isOpen && until && !isPast ? until.toISOString() : null;
  const { data: preview } = useQuery({
    queryKey: pauseKeys.preview(untilText),
    queryFn: () => pause.preview(untilText),
    enabled: untilText !== null,
    staleTime: 0,
  });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await pause.set({ until: untilText });
      await refreshPosts(queryClient);
      notify(
        untilText
          ? `Nothing goes out from ${username} until ${formatServerDateTime(untilText)}`
          : `Nothing goes out from ${username} until you resume`
      );
      onClose();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  const waiting = !preview
    ? 'scheduled posts wait'
    : preview.waiting === 0
      ? 'no post is scheduled in that time'
      : preview.waiting === 1
        ? '1 scheduled post waits'
        : `${preview.waiting} scheduled posts wait`;

  return (
    <Dialog open onOpenChange={(open) => !open && !isBusy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {paused ? 'Change the pause of' : 'Pause posting from'} {username}
          </DialogTitle>
          <DialogDescription>Times in {serverZoneName()}</DialogDescription>
        </DialogHeader>
        <RadioGroup
          aria-label="How long"
          value={isOpen ? 'open' : 'until'}
          onValueChange={(value) => setOpenEnd(value === 'open')}
          className="gap-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            <RadioGroupItem value="until" id="pause-until" />
            <Label htmlFor="pause-until" className="mr-1">
              Until
            </Label>
            <Input
              type="date"
              aria-label="Until which day"
              value={when.date}
              onFocus={() => setOpenEnd(false)}
              onChange={(event) => setWhen({ ...when, date: event.target.value })}
              className="w-[9.5rem]"
            />
            <TimeInput
              aria-label="Until what time"
              value={when.time}
              onChange={(time) => {
                setOpenEnd(false);
                setWhen((before) => ({ ...before, time }));
              }}
            />
          </div>
          <div className="flex min-h-9 items-center gap-2">
            <RadioGroupItem value="open" id="pause-open" />
            <Label htmlFor="pause-open">Until I resume</Label>
          </div>
        </RadioGroup>
        {!isOpen && isPast ? (
          <p role="alert" className="text-danger">
            This time has passed. Choose a later one.
          </p>
        ) : (
          <div className="space-y-2 text-muted-foreground" aria-live="polite">
            <p>
              Nothing goes out from {username}
              {untilText && ` until ${formatServerDateTime(untilText)}`}: {waiting}, and automations
              skip their times.
              {!isOpen && preview?.firstAt && (
                <>
                  {' '}
                  After that they go out from {formatServerDateTime(preview.firstAt)}
                  {preview.waiting > 1 &&
                    preview.lastAt &&
                    `, the last ${formatServerDateTime(preview.lastAt)}`}
                  .
                </>
              )}
            </p>
            <p>Sales go on. A post that is being sent right now still finishes.</p>
          </div>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={isBusy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={isBusy || (!isOpen && untilText === null)} onClick={() => void save()}>
            {isBusy && <Loader2 className="animate-spin" />}
            {paused ? 'Save' : 'Pause posting'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
