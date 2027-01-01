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
import { useMutation } from '@tanstack/react-query';
import { ExternalLink, FileImage } from 'lucide-react';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/hooks/use-toast';
import { errorText } from '@/hooks/useFailedActions';
import { deviations } from '@/lib/api';
import { fallbackImageToOriginal, ImageSize, selectImageVariant } from '@/lib/image';
import type { Deviation, DeviationFile } from '@isekai/shared';

const isUncertain = ({ publishState }: DeviationFile) =>
  publishState === 'started' || publishState === 'unknown';

interface MayBeLiveDialogProps {
  deviation: Deviation;
  username: string | undefined;
  onClose: () => void;
  /** Loads the deviation again, so that only the files without an answer are left. */
  refresh: () => Promise<unknown>;
}

/**
 * The questions about a deviation that may already be on DeviantArt. Only the artist can
 * answer them: publishing it again without looking could post it twice.
 */
export function MayBeLiveDialog({ deviation, username, onClose, refresh }: MayBeLiveDialogProps) {
  const files = deviation.files.filter(isUncertain);
  const [again, setAgain] = useState<DeviationFile | null>(null);
  const galleryUrl = username
    ? `https://www.deviantart.com/${username}/gallery/all`
    : 'https://www.deviantart.com';

  const answer = useMutation({
    mutationFn: ({ fileId, url }: { fileId: string; url?: string }) =>
      url === undefined
        ? deviations.publishAgain(deviation.id, fileId)
        : deviations.confirmLive(deviation.id, { fileId, url }),
    onSuccess: async (result) => {
      if (result.status === 'published') {
        toast({ title: 'Published', description: 'Saved with its link on DeviantArt' });
      } else if (result.status === 'failed') {
        toast({
          title: 'Answer saved',
          description: result.mayBeLive
            ? 'Answer the other images too. Nothing is published before that.'
            : result.errorMessage,
        });
      } else {
        toast({ title: 'Publishing', description: 'It will be published again now' });
      }
      await refresh();
    },
    onError: async (error) => {
      // 400 is about the link and is shown next to it. Otherwise the deviation may have
      // changed, for example by an answer in another tab.
      if ((error as { status?: number }).status === 400) return;
      toast({ title: 'Error', description: errorText(error), variant: 'destructive' });
      await refresh();
    },
  });
  const rejectedLink =
    (answer.error as { status?: number } | null)?.status === 400 ? answer.variables : undefined;

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="pr-6 [overflow-wrap:anywhere]">
              Is "{deviation.title}" live?
            </DialogTitle>
            <DialogDescription>
              Isekai sent it to DeviantArt but never got an answer, and could not find it. It may
              already be in your gallery, so it is not sent again until you have looked.
            </DialogDescription>
          </DialogHeader>
          <Button variant="outline" asChild>
            <a href={galleryUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-4 w-4" />
              {username ? `Open the gallery of @${username}` : 'Open DeviantArt'}
            </a>
          </Button>
          {files.length > 1 && (
            <p className="text-sm text-muted-foreground">
              {files.length} images have no answer. Each one is a deviation of its own on
              DeviantArt, so look for each of them.
            </p>
          )}
          <div className="divide-y divide-border">
            {files.map((file) => (
              <UncertainFile
                key={file.id}
                file={file}
                isBusy={answer.isPending}
                error={rejectedLink?.fileId === file.id ? errorText(answer.error) : undefined}
                onLive={(url) => answer.mutate({ fileId: file.id, url })}
                onPublishAgain={() => setAgain(file)}
              />
            ))}
          </div>
        </DialogContent>
      </Dialog>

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
    </>
  );
}

function UncertainFile({
  file,
  isBusy,
  error,
  onLive,
  onPublishAgain,
}: {
  file: DeviationFile;
  isBusy: boolean;
  error: string | undefined;
  onLive: (url: string) => void;
  onPublishAgain: () => void;
}) {
  const [url, setUrl] = useState('');
  const inputId = `live-link-${file.id}`;

  return (
    <form
      className="space-y-3 py-4 first:pt-0 last:pb-0"
      aria-label={file.originalFilename}
      onSubmit={(event) => {
        event.preventDefault();
        if (url.trim()) onLive(url.trim());
      }}
    >
      <div className="flex items-center gap-3">
        <div className="w-14 h-14 rounded overflow-hidden bg-muted flex items-center justify-center flex-shrink-0">
          {file.storageUrl ? (
            <img
              src={selectImageVariant(file, ImageSize.XS)}
              alt=""
              className="w-full h-full object-cover object-center"
              onError={(event) => fallbackImageToOriginal(event.currentTarget, file.storageUrl)}
            />
          ) : (
            <FileImage className="h-5 w-5 text-muted-foreground" />
          )}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{file.originalFilename}</p>
          {file.publishStartedAt && (
            <p className="text-xs text-muted-foreground">
              Sent{' '}
              {new Date(file.publishStartedAt).toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })}
            </p>
          )}
        </div>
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
          <p id={`${inputId}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={isBusy || !url.trim()}>
          It is live
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isBusy}
          onClick={onPublishAgain}
        >
          Publish again
        </Button>
      </div>
    </form>
  );
}
