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
import { Loader2 } from 'lucide-react';
import type { PostRow, SessionAccount } from '@isekai/shared/api';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/request';
import { PostPicture } from './PostPicture';

interface ConfirmPublicProps {
  open: boolean;
  title: string;
  account: Pick<SessionAccount, 'username'>;
  posts: PostRow[];
  text?: string;
  /** "Publish to mira" */
  confirmLabel: string;
  /** The window stays open with the reason if it throws. */
  onConfirm(): Promise<void>;
  onClose(): void;
}

const SHOWN = 5;

/** The one question before anything becomes public. The keyboard starts on Cancel. */
export function ConfirmPublic({
  open,
  title,
  account,
  posts,
  text = posts.length === 1 ? 'It is public at once.' : 'They are public at once.',
  confirmLabel,
  onConfirm,
  onClose,
}: ConfirmPublicProps) {
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setError(null);
    onClose();
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      close();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(isOpen) => !isOpen && !isBusy && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{title}</AlertDialogTitle>
          <AlertDialogDescription>
            To <strong className="font-medium text-foreground">{account.username}</strong>. {text}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {posts.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {posts.slice(0, SHOWN).map((post) => (
              <PostPicture key={post.id} post={post} className="h-14 w-14 rounded" />
            ))}
            {posts.length === 1 && <p className="min-w-0 flex-1 truncate">{posts[0].title}</p>}
            {posts.length > SHOWN && (
              <p className="text-muted-foreground">and {posts.length - SHOWN} more</p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isBusy}>Cancel</AlertDialogCancel>
          <Button disabled={isBusy} onClick={() => void confirm()}>
            {isBusy && <Loader2 className="animate-spin" />}
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
