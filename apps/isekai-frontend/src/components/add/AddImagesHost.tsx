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

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MAX_IDS_IN_QUERY, type PostRow } from '@isekai/shared/api';
import { ScheduleWindow } from '@/components/post/ScheduleWindow';
import { ConfirmPublic } from '@/components/shared/ConfirmPublic';
import { notify } from '@/components/shared/notify';
import { usePostActions } from '@/hooks/usePostActions';
import { posts } from '@/lib/api/posts';
import { refreshPosts } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { useAccount } from '@/stores/session';
import { useAddImages } from './add-images';
import { AddWindow } from './AddWindow';
import { closeUpload, isUploading, useUploads, type Upload } from './uploads';
import { UploadBar } from './UploadBar';

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;

/** Files can be dropped anywhere. Without this the browser would leave the app to show them. */
function useDroppedFiles(onDrop: (files: File[]) => void): boolean {
  const [isOver, setOver] = useState(false);
  useEffect(() => {
    // A picture of the page itself can be dragged too, and then also has files
    let isOwn = false;
    const start = () => {
      isOwn = true;
    };
    const end = () => {
      isOwn = false;
    };
    // dragleave also comes when the pointer goes from one element to another
    const over = (event: DragEvent) => {
      if (isOwn || !hasFiles(event)) return;
      event.preventDefault();
      setOver(true);
    };
    const leave = (event: DragEvent) => {
      if (!event.relatedTarget) setOver(false);
    };
    const drop = (event: DragEvent) => {
      if (isOwn || !hasFiles(event)) return;
      event.preventDefault();
      setOver(false);
      onDrop([...(event.dataTransfer?.files ?? [])]);
    };
    window.addEventListener('dragstart', start);
    window.addEventListener('dragend', end);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragstart', start);
      window.removeEventListener('dragend', end);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [onDrop]);
  return isOver;
}

/** What comes after the upload, with the posts that were added. */
interface Next {
  then: 'schedule' | 'publish';
  posts: PostRow[];
}

async function readPosts(ids: string[]): Promise<PostRow[]> {
  const rows: PostRow[] = [];
  for (let start = 0; start < ids.length; start += MAX_IDS_IN_QUERY) {
    rows.push(...(await posts.byIds(ids.slice(start, start + MAX_IDS_IN_QUERY))).items);
  }
  return rows;
}

/**
 * The Add images window, the drop area and the progress. Mounted once, around all pages, so an
 * upload goes on while the person looks at something else.
 */
export function AddImagesHost() {
  const account = useAccount();
  const client = useQueryClient();
  const { isOpen, open, close } = useAddImages();
  const uploads = useUploads();
  const { publish } = usePostActions();
  const isDragging = useDroppedFiles(open);
  // One after another, if two uploads end together
  const [next, setNext] = useState<Next[]>([]);
  const [reported] = useState(() => new Map<string, number>());

  const isAtWork = isUploading(uploads);
  useEffect(() => {
    if (!isAtWork) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [isAtWork]);

  const report = async (upload: Upload, fresh: string[], images: number) => {
    const then = upload.plan!.then;
    const added = upload.plan!.isOnePost
      ? `1 post with ${images} ${images === 1 ? 'image' : 'images'}`
      : String(images);
    const place = then === 'review' ? 'Review' : 'Ready';
    const text = `${upload.isCancelled ? 'Stopped. ' : ''}${added} added to ${place}`;
    const link =
      then === 'review'
        ? { to: '/review', label: 'Show them' }
        : // In the order of the files
          { to: `/posts/ready?upload=${upload.id}&sort=oldest`, label: 'Show them' };
    if (upload.isCancelled || then === 'ready' || then === 'review') {
      notify(text, { link });
      return;
    }
    try {
      const rows = await readPosts(fresh);
      if (rows.length > 0) setNext((before) => [...before, { then, posts: rows }]);
    } catch (error) {
      notify(`${text}. ${errorText(error)}`, { link, tone: 'error' });
    }
  };

  useEffect(() => {
    for (const upload of uploads.running) {
      if (!upload.isOver) continue;
      const files = upload.files.filter(({ state }) => state === 'added').length;
      const before = reported.get(upload.id) ?? 0;
      if (files > before) {
        reported.set(upload.id, files);
        const isOnePost = upload.plan!.isOnePost;
        // After a retry only what is new
        const fresh = isOnePost ? upload.postIds : upload.postIds.slice(before);
        void refreshPosts(client);
        void report(upload, fresh, isOnePost ? files : files - before);
      } else if (upload.isCancelled) {
        notify('Stopped. Nothing was added.');
      }
      if (upload.isCancelled || files === upload.files.length) closeUpload(upload.id);
    }
  }, [uploads.running]);

  const [first] = next;
  const nextIsDone = () => setNext((before) => before.slice(1));
  const count = first?.posts.length ?? 0;

  return (
    <>
      {isOpen && <AddWindow onClose={close} />}
      {uploads.running.length > 0 && <UploadBar uploads={uploads.running} />}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-background/85 p-6">
          <p className="rounded-lg border-2 border-dashed border-primary bg-card px-10 py-12 text-lg font-semibold">
            Drop to add to {account.username}
          </p>
        </div>
      )}
      {first?.then === 'schedule' && !isOpen && (
        <ScheduleWindow posts={first.posts} mode="schedule" onClose={nextIsDone} />
      )}
      {first?.then === 'publish' && (
        <ConfirmPublic
          open={!isOpen}
          title={`Publish ${count === 1 ? '1 post' : `${count} posts`} now?`}
          account={account}
          posts={first.posts}
          confirmLabel={`Publish to ${account.username}`}
          onConfirm={async () => {
            const { refused } = await publish(first.posts.map(({ id }) => id));
            if (refused.length === 0) return;
            const ids = new Set(refused.map(({ id }) => id));
            // The window stays with those that are left
            setNext((before) => [
              { ...first, posts: first.posts.filter(({ id }) => ids.has(id)) },
              ...before.slice(1),
            ]);
            throw new Error(
              `${refused.length === 1 ? '1 post was' : `${refused.length} posts were`} not published: ${refused[0].reason}`
            );
          }}
          onClose={nextIsDone}
        />
      )}
    </>
  );
}
