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

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { DeviantArtGalleryFolder } from '@isekai/shared';
import { notify } from '@/components/shared/notify';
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
import { galleries } from '@/lib/api/folders';
import { galleryFolderKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';

export function DeleteFolderDialog({
  folder,
  onClose,
  onDeleted,
}: {
  folder: DeviantArtGalleryFolder;
  onClose(): void;
  onDeleted?(): void;
}) {
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: () => galleries.delete(folder.folderid),
    onSuccess: () => {
      notify(`Folder “${folder.name}” deleted.`);
      onClose();
      onDeleted?.();
      void client.invalidateQueries({ queryKey: galleryFolderKeys.all });
    },
  });

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete the folder “{folder.name}”?</AlertDialogTitle>
          <AlertDialogDescription>
            It is removed from DeviantArt, and this cannot be undone. Its posts stay published.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.error && (
          <p role="alert" className="text-sm text-destructive">
            {errorText(remove.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Delete folder
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
