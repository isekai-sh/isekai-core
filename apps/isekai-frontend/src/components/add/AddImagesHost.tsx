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
import { posts } from '@/lib/api/posts';
import { uploads } from '@/lib/api/uploads';
import { refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { useAccount } from '@/stores/session';
import { useAddImages } from './add-images';

const titleOf = (file: File) => file.name.replace(/\.[^.]+$/, '').slice(0, 50);

async function addOne(file: File, uploadId: string): Promise<void> {
  const target = await uploads.start({
    filename: file.name,
    contentType: file.type,
    fileSize: file.size,
  });
  const answer = await fetch(target.uploadUrl, {
    method: 'PUT',
    body: file,
    headers: { 'Content-Type': file.type },
  });
  if (!answer.ok) throw new Error('The storage did not take the file');
  const post = await posts.create({ title: titleOf(file), destination: 'ready', uploadId });
  await uploads.complete({
    fileId: target.fileId,
    deviationId: post.id,
    storageKey: target.storageKey,
    originalFilename: file.name,
    mimeType: file.type,
    fileSize: file.size,
  });
}

/** The Add images window. Mounted once, around all pages, so an upload outlives a page. */
export function AddImagesHost() {
  const { username } = useAccount();
  const queryClient = useQueryClient();
  const { isOpen, files: dropped, close } = useAddImages();
  const [chosen, setChosen] = useState<File[]>([]);
  const [isBusy, setBusy] = useState(false);
  const files = chosen.length > 0 ? chosen : dropped;

  const leave = () => {
    setChosen([]);
    close();
  };
  const add = async () => {
    setBusy(true);
    const uploadId = crypto.randomUUID();
    let added = 0;
    for (const file of files) {
      try {
        await addOne(file, uploadId);
        added++;
      } catch (error) {
        notify(`${file.name}: ${errorText(error)}`, { tone: 'error' });
      }
    }
    setBusy(false);
    await refreshPosts(queryClient);
    if (added > 0) {
      const link = { to: `/posts/ready?upload=${uploadId}`, label: 'Show them' };
      notify(`${added} added to Ready`, { link });
      leave();
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !isBusy && leave()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add images to {username}</DialogTitle>
          <DialogDescription>Each one becomes a post in Ready.</DialogDescription>
        </DialogHeader>
        <Input
          type="file"
          multiple
          accept="image/jpeg,image/png,image/gif,image/webp"
          aria-label="Images"
          disabled={isBusy}
          onChange={(event) => setChosen([...(event.target.files ?? [])])}
        />
        <DialogFooter>
          <Button variant="outline" disabled={isBusy} onClick={leave}>
            Cancel
          </Button>
          <Button disabled={isBusy || files.length === 0} onClick={() => void add()}>
            Add {files.length === 1 ? '1 image' : `${files.length} images`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
