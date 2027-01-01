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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { countDeviations, type FailedAction } from '@/hooks/useFailedActions';
import type { Deviation } from '@isekai/shared';

interface FailedActionDialogProps {
  /** Nothing is open while this is null. */
  request: { type: FailedAction['type']; posts: Deviation[] } | null;
  onClose: () => void;
  onConfirm: (action: FailedAction) => void;
}

/** Asks before an action of the Failed page, or for the date to schedule for. */
export function FailedActionDialog({ request, onClose, onConfirm }: FailedActionDialogProps) {
  if (!request) return null;
  return request.type === 'schedule' ? (
    <ScheduleDialog posts={request.posts} onClose={onClose} onConfirm={onConfirm} />
  ) : (
    <ConfirmDialog
      type={request.type}
      posts={request.posts}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}

interface OpenDialogProps {
  posts: Deviation[];
  onClose: () => void;
  onConfirm: (action: FailedAction) => void;
}

function ConfirmDialog({
  type,
  posts,
  onClose,
  onConfirm,
}: OpenDialogProps & { type: 'retry' | 'draft' | 'delete' }) {
  const subject = posts.length === 1 ? `"${posts[0].title}"` : countDeviations(posts.length);
  const isOnlyCopy = posts.some((post) => post.mayBeLive);
  const texts = {
    retry: {
      title: `Publish ${subject} now?`,
      description: 'Files that are already live are not sent again.',
      confirm: 'Publish Now',
    },
    draft: {
      title: `Move ${subject} back to drafts?`,
      description:
        'An automation that is on can pick up drafts and publish them by itself. Anything that failed stays here until you decide.',
      confirm: 'Move to Drafts',
    },
    delete: {
      title: `Delete ${subject}?`,
      description: isOnlyCopy
        ? 'It is not certain that this deviation is on DeviantArt. If it is not, this deletes the only original that Isekai has. Check your gallery first. This action cannot be undone.'
        : 'This deletes the images too. This action cannot be undone.',
      confirm: isOnlyCopy ? 'Delete the original anyway' : 'Delete',
    },
  }[type];

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{texts.title}</AlertDialogTitle>
          <AlertDialogDescription>{texts.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => onConfirm({ type, posts })}
            className={
              type === 'delete'
                ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
                : undefined
            }
          >
            {texts.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ScheduleDialog({ posts, onClose, onConfirm }: OpenDialogProps) {
  const [date, setDate] = useState<Date | undefined>(undefined);
  const subject = posts.length === 1 ? `"${posts[0].title}"` : countDeviations(posts.length);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">Schedule {subject}</DialogTitle>
          <DialogDescription>
            {posts.length === 1 ? 'It is' : 'They are all'} published at this time. Files that are
            already live are not sent again.
          </DialogDescription>
        </DialogHeader>
        <DateTimePicker date={date} setDate={setDate} label="" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!date}
            onClick={() =>
              date && onConfirm({ type: 'schedule', posts, scheduledAt: date.toISOString() })
            }
          >
            Schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
