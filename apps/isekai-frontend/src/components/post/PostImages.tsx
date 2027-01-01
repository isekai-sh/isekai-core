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
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import type { PostDetail } from '@isekai/shared/api';
import { notify } from '@/components/shared/notify';
import { PostPicture } from '@/components/shared/PostPicture';
import { Button } from '@/components/ui/button';
import { posts } from '@/lib/api/posts';
import { postKeys } from '@/lib/query-keys';
import { errorText } from '@/lib/request';
import { cn } from '@/lib/utils';

/** The image as large as it fits. Several are a strip, whose order can be changed. */
export function PostImages({ post }: { post: PostDetail }) {
  const client = useQueryClient();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [isMoving, setMoving] = useState(false);
  const files = post.fileList;
  const index = Math.max(
    0,
    files.findIndex(({ id }) => id === chosenId)
  );
  const file = files[index];
  const picture =
    (index === 0 ? post.largePicture : null) ?? file?.original ?? file?.picture ?? post.picture;

  const move = async (by: -1 | 1) => {
    const ids = files.map(({ id }) => id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    setMoving(true);
    setChosenId(file.id);
    try {
      await posts.reorderFiles(post.id, ids);
      await client.invalidateQueries({ queryKey: postKeys.detail(post.id) });
    } catch (error) {
      notify(errorText(error), { tone: 'error' });
    } finally {
      setMoving(false);
    }
  };

  return (
    <div className="space-y-2">
      {file?.isVideo && file.original ? (
        <video
          key={file.id}
          controls
          src={file.original}
          poster={file.picture ?? undefined}
          className="max-h-[34vh] lg:max-h-[40vh] w-full rounded-lg bg-background"
        />
      ) : picture ? (
        <img
          src={picture}
          alt={post.title}
          className="mx-auto max-h-[34vh] lg:max-h-[40vh] max-w-full rounded-lg object-contain"
        />
      ) : (
        <PostPicture
          post={{ title: post.title, picture: null }}
          className="h-32 w-32 rounded-lg text-2xl"
        />
      )}
      {files.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          {files.map(({ id, name, picture: small }, place) => (
            <button
              key={id}
              type="button"
              aria-label={`Image ${place + 1}, ${name}`}
              aria-pressed={place === index}
              onClick={() => setChosenId(id)}
              className={cn('rounded', place === index && 'ring-2 ring-primary')}
            >
              <PostPicture post={{ title: name, picture: small }} className="h-14 w-14 rounded" />
            </button>
          ))}
          {post.canEdit && (
            <span className="ml-auto flex gap-1">
              <span className="mr-1 self-center text-sm text-muted-foreground">Move</span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Move this image forward"
                disabled={isMoving || index === 0}
                onClick={() => void move(-1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Move this image back"
                disabled={isMoving || index === files.length - 1}
                onClick={() => void move(1)}
              >
                <ChevronRight />
              </Button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
