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
import type { DeviantArtGalleryFolder } from '@isekai/shared';
import { notify } from '@/components/shared/notify';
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
import { Textarea } from '@/components/ui/textarea';
import { galleries } from '@/lib/api/folders';
import { galleryFolderKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';

/**
 * A new folder, or changes to one. Mount it when it opens, so that it starts from what the folder
 * is then, not from what was typed the last time (FL2).
 */
export function FolderDialog({
  folder,
  onClose,
}: {
  folder?: DeviantArtGalleryFolder;
  onClose(): void;
}) {
  const client = useQueryClient();
  const [name, setName] = useState(folder?.name ?? '');
  const [description, setDescription] = useState(folder?.description ?? '');

  const save = useMutation({
    mutationFn: async () => {
      if (!folder) {
        await galleries.create({
          folder: name.trim(),
          description: description.trim() || undefined,
        });
        return;
      }
      // Only what was changed, so that an old value does not overwrite a newer one
      await galleries.update(folder.folderid, {
        ...(name.trim() !== folder.name && { foldername: name.trim() }),
        ...(description !== (folder.description ?? '') && { description }),
      });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: galleryFolderKeys.all });
      notify(folder ? 'Folder saved.' : `Folder “${name.trim()}” created.`);
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{folder ? 'Edit folder' : 'New folder'}</DialogTitle>
          <DialogDescription>The folder is part of your profile on DeviantArt.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) save.mutate();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="folder-name">Name</Label>
            <Input
              id="folder-name"
              value={name}
              maxLength={50}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="folder-description">Description</Label>
            <Textarea
              id="folder-description"
              rows={4}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          {save.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorText(save.error)}
            </p>
          )}
          {!name.trim() && <p className="text-xs text-muted-foreground">Give the folder a name.</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!name.trim() || save.isPending}>
              {folder ? 'Save' : 'Create folder'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
