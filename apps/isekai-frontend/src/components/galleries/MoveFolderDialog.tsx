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
import type { DeviantArtGalleryFolder } from '@isekai/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';

interface MoveFolderDialogProps {
  folder: DeviantArtGalleryFolder;
  /** All folders in their order on DeviantArt */
  folders: DeviantArtGalleryFolder[];
  /** The index the folder gets */
  onMove(to: number): void;
  onClose(): void;
}

/** Another place for a folder. With many folders, dragging one across the page is hard work. */
export function MoveFolderDialog({ folder, folders, onMove, onClose }: MoveFolderDialogProps) {
  const others = folders.filter(({ folderid }) => folderid !== folder.folderid);
  const from = folders.findIndex(({ folderid }) => folderid === folder.folderid);
  const [to, setTo] = useState(from);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">Move {folder.name}</DialogTitle>
          <DialogDescription>This changes the order on your DeviantArt profile.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onMove(to);
            onClose();
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="folder-place">Place</Label>
            <select
              id="folder-place"
              value={to}
              onChange={(event) => setTo(Number(event.target.value))}
              className="h-11 w-full min-w-0 truncate rounded-md border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9 md:text-sm"
            >
              <option value={0}>First</option>
              {others.map((other, index) => (
                <option key={other.folderid} value={index + 1}>
                  After {other.name}
                </option>
              ))}
            </select>
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={to === from}>
              Move
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
