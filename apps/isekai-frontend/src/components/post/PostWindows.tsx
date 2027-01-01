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

import type { BatchResult, PostRow } from '@isekai/shared/api';
import { ConfirmPublic } from '@/components/shared/ConfirmPublic';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { SellWindow } from '@/components/sales/SellWindow';
import { Button } from '@/components/ui/button';
import type { PostActions } from '@/hooks/usePostActions';
import { useAccount } from '@/stores/session';
import { DescriptionWindow, FolderWindow, TagsWindow } from './EditWindows';
import { ScheduleWindow } from './ScheduleWindow';

export interface PostWindow {
  kind: 'schedule' | 'change' | 'publish' | 'sell' | 'tags' | 'folder' | 'description' | 'delete';
  /** Also those that are not loaded */
  ids: string[];
  /** The loaded ones. All of them for a schedule and a sale. */
  posts: PostRow[];
}

interface PostWindowsProps {
  open: PostWindow | null;
  actions: PostActions;
  /** For the selection: the refused ones stay chosen */
  onDone?(result: BatchResult, kind: PostWindow['kind']): void;
  onClose(): void;
}

const mayBeLive = (post: PostRow | undefined) => post?.problem?.fix === 'answer';

/** Every question between choosing an action for posts and doing it. */
export function PostWindows({ open, actions, onDone, onClose }: PostWindowsProps) {
  const account = useAccount();
  if (!open) return null;
  const { kind, ids, posts } = open;
  const number = ids.length === 1 ? (posts[0]?.title ?? '1 post') : `${ids.length} posts`;
  const finish = async (work: Promise<BatchResult>) => {
    const result = await work;
    onClose();
    onDone?.(result, kind);
  };

  if (kind === 'schedule' || kind === 'change') {
    return (
      <ScheduleWindow
        posts={posts}
        mode={kind}
        onDone={(result) => onDone?.(result, kind)}
        onClose={onClose}
      />
    );
  }
  if (kind === 'sell') return <SellWindow posts={posts} onClose={onClose} />;
  if (kind === 'publish') {
    return (
      <ConfirmPublic
        open
        title={`Publish ${number} to ${account.username} now?`}
        account={account}
        posts={posts}
        text={ids.length === 1 ? 'It is public at once.' : 'They are public at once.'}
        confirmLabel={`Publish to ${account.username}`}
        onConfirm={() => finish(actions.publish(ids))}
        onClose={onClose}
      />
    );
  }
  if (kind === 'delete') {
    const isUncertain = ids.length === 1 && mayBeLive(posts[0]);
    return (
      <AlertDialog open onOpenChange={(isOpen) => !isOpen && !actions.isBusy && onClose()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">
              Delete {number} for good?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {isUncertain
                ? 'It may already be live. Deleting it here removes the only original that Isekai has, and does not take it off DeviantArt.'
                : 'The images are deleted too. This cannot be undone.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actions.isBusy}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={actions.isBusy}
              onClick={() => void finish(actions.remove(ids, isUncertain || undefined))}
            >
              Delete for good
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  const Window = { tags: TagsWindow, folder: FolderWindow, description: DescriptionWindow }[kind];
  return (
    <Window
      count={ids.length}
      posts={posts}
      isBusy={actions.isBusy}
      onSave={(changes) => void finish(actions.edit(ids, changes))}
      onClose={onClose}
    />
  );
}
