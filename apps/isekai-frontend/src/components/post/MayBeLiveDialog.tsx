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
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import type { PostDetail, PostFile } from '@isekai/shared/api';
import { notify } from '@/components/shared/notify';
import { PostPicture } from '@/components/shared/PostPicture';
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
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCounts } from '@/hooks/useCounts';
import { posts } from '@/lib/api/posts';
import { refreshAround, showChanged } from '@/lib/post-lists';
import { postKeys } from '@/lib/query-keys';
import { ApiError, errorText } from '@/lib/request';
import { watchSent } from '@/lib/sent-posts';
import { useAccount } from '@/stores/session';

const isUncertain = ({ state }: PostFile) => state === 'started' || state === 'unknown';

/**
 * The questions about a post that may already be on DeviantArt. Only the artist can
 * answer them: publishing it again without looking could post it twice.
 *
 * @param onAnswered after the last answer
 */
export function MayBeLive({ post, onAnswered }: { post: PostDetail; onAnswered?: () => void }) {
  const { username } = useAccount();
  const { data: counts } = useCounts();
  const queryClient = useQueryClient();
  const files = post.fileList.filter(isUncertain);
  const [again, setAgain] = useState<PostFile | null>(null);

  /** So that only the files without an answer are left. */
  const refresh = async (): Promise<PostDetail> => {
    const current = await posts.get(post.id);
    queryClient.setQueryData(postKeys.detail(post.id), current);
    showChanged(queryClient, [current]);
    void refreshAround(queryClient);
    return current;
  };

  const answer = useMutation({
    mutationFn: ({ fileId, url }: { fileId: string; url?: string }) =>
      url === undefined
        ? posts.publishAgain(post.id, fileId)
        : posts.confirmLive(post.id, { fileId, url }),
    onSuccess: async () => {
      const current = await refresh();
      if (current.fileList.some(isUncertain)) {
        notify('Answer saved. Answer the other images too, nothing goes out before that.');
        return;
      }
      if (current.state === 'published') notify('Saved with its link on DeviantArt');
      else if (current.state === 'failed') notify(`Answer saved. ${current.problem?.text ?? ''}`);
      else {
        watchSent(queryClient, [current], [post]);
        notify('It goes out again now');
      }
      onAnswered?.();
    },
    onError: async (error) => {
      // 400 is about the link and is shown next to it. Otherwise the post may have changed, for
      // example by an answer in another tab.
      if (error instanceof ApiError && error.status === 400) return;
      notify(errorText(error), { tone: 'error' });
      await refresh();
    },
  });
  const rejectedLink =
    answer.error instanceof ApiError && answer.error.status === 400 ? answer.variables : undefined;

  return (
    <div className="space-y-4">
      <p className="text-sm">
        Isekai sent it to DeviantArt but never got an answer, and could not find it. It may already
        be in your gallery, so it is not sent again until you have looked.
      </p>
      <Button variant="outline" asChild>
        <a
          href={`https://www.deviantart.com/${username}/gallery/all`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink className="h-4 w-4" />
          Open the gallery of {username}
        </a>
      </Button>
      {files.length > 1 && (
        <p className="text-sm text-muted-foreground">
          {files.length} images have no answer. Each one is a post of its own on DeviantArt, so look
          for each of them.
        </p>
      )}
      <div className="divide-y divide-border">
        {files.map((file) => (
          <UncertainFile
            key={file.id}
            file={file}
            isBusy={answer.isPending}
            isPaused={Boolean(counts?.paused)}
            error={rejectedLink?.fileId === file.id ? errorText(answer.error) : undefined}
            onLive={(url) => answer.mutate({ fileId: file.id, url })}
            onPublishAgain={() => setAgain(file)}
          />
        ))}
      </div>

      <AlertDialog open={again !== null} onOpenChange={(open) => !open && setAgain(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Publish it again?</AlertDialogTitle>
            <AlertDialogDescription>
              If it is already on DeviantArt, this creates a duplicate. Only continue if you looked
              in your gallery and it is not there.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => again && answer.mutate({ fileId: again.id })}>
              Publish again
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The same questions over any page. */
export function MayBeLiveDialog({ post, onClose }: { post: PostDetail; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-6 [overflow-wrap:anywhere]">
            Is "{post.title}" live?
          </DialogTitle>
        </DialogHeader>
        <MayBeLive post={post} onAnswered={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function UncertainFile({
  file,
  isBusy,
  isPaused,
  error,
  onLive,
  onPublishAgain,
}: {
  file: PostFile;
  isBusy: boolean;
  isPaused: boolean;
  error: string | undefined;
  onLive: (url: string) => void;
  onPublishAgain: () => void;
}) {
  const [url, setUrl] = useState('');
  const inputId = `live-link-${file.id}`;

  return (
    <form
      className="space-y-3 py-4 first:pt-0 last:pb-0"
      aria-label={file.name}
      onSubmit={(event) => {
        event.preventDefault();
        if (url.trim()) onLive(url.trim());
      }}
    >
      <div className="flex items-center gap-3">
        <PostPicture
          post={{ title: file.name, picture: file.picture }}
          className="h-14 w-14 shrink-0 rounded"
        />
        <p className="min-w-0 truncate text-sm font-medium">{file.name}</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={inputId}>Its link on DeviantArt</Label>
        <Input
          id={inputId}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://www.deviantart.com/..."
          maxLength={500}
          aria-invalid={error !== undefined}
          aria-describedby={error ? `${inputId}-error` : undefined}
        />
        {error && (
          <p id={`${inputId}-error`} role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={isBusy || !url.trim()}>
          It is live
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isBusy || isPaused}
          onClick={onPublishAgain}
        >
          Publish again
        </Button>
        {(isPaused || !url.trim()) && (
          <span className="text-sm text-muted-foreground">
            {[
              !url.trim() && 'If it is live, enter its link first.',
              isPaused && 'Posting is paused.',
            ]
              .filter(Boolean)
              .join(' ')}
          </span>
        )}
      </div>
    </form>
  );
}
