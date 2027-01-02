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

import { useState, type ReactNode } from 'react';
import type { PostDetail, PostRow } from '@isekai/shared/api';
import { PostPicture } from '@/components/shared/PostPicture';
import { cn } from '@/lib/utils';

interface LargePictureProps {
  post: PostRow;
  /** Loads later. Adds the other files and the originals. */
  detail?: PostDetail;
  /** Loads the original, which has more to see */
  isZoomed?: boolean;
  /** Gives the height */
  className?: string;
  children?: ReactNode;
}

/**
 * The image as large as its box. The small one shows at once and the large one comes on top, so
 * moving on never waits. If there is no large one, the original is loaded.
 */
export function LargePicture({
  post,
  detail,
  isZoomed = false,
  className,
  children,
}: LargePictureProps) {
  const [chosen, setChosen] = useState(0);
  const files = detail?.fileList ?? [];
  const file = files[chosen];
  const small = chosen === 0 ? post.picture : (file?.picture ?? null);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        className={cn(
          'relative flex items-center justify-center overflow-hidden rounded-lg border bg-card',
          className
        )}
      >
        {file?.isVideo && file.original ? (
          <video
            key={file.id}
            src={file.original}
            controls
            aria-label={post.title}
            className="h-full w-full object-contain"
          />
        ) : (
          <Layers
            key={file?.id && chosen > 0 ? file.id : post.id}
            title={post.title}
            small={small}
            large={[chosen === 0 ? post.largePicture : null, file?.original ?? null]}
            detailed={isZoomed ? (file?.original ?? null) : null}
          />
        )}
        {children}
      </div>
      {files.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Files of this post">
          {files.map((one, index) => (
            <button
              key={one.id}
              type="button"
              aria-label={`Show ${one.name}`}
              aria-pressed={index === chosen}
              onClick={() => setChosen(index)}
              className={cn(
                'shrink-0 overflow-hidden rounded border-2 border-transparent',
                index === chosen && 'border-primary'
              )}
            >
              <PostPicture
                post={{ title: one.name, picture: one.picture }}
                className="h-12 w-12 text-xs"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Layers({
  title,
  small,
  large,
  detailed,
}: {
  title: string;
  small: string | null;
  /** The first one that can be shown */
  large: (string | null)[];
  /** Comes on top of the others */
  detailed: string | null;
}) {
  const [broken, setBroken] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<string | null>(null);
  const usable = (source: string | null) => source !== null && !broken.includes(source);
  const source = large.find(usable) ?? null;
  const shown = 'absolute inset-0 h-full w-full object-contain';
  const isBroken = (one: string) => setBroken((before) => [...before, one]);

  return (
    <>
      {usable(small) ? (
        <img
          src={small!}
          alt={source === loaded ? '' : title}
          draggable={false}
          onError={() => isBroken(small!)}
          // It may be cut to another shape
          className={cn(shown, source !== null && source === loaded && 'opacity-0')}
        />
      ) : (
        !source && (
          <span role="img" aria-label={`${title}, no picture`} className="contents">
            <PostPicture post={{ title, picture: null }} className="h-full w-full text-4xl" />
          </span>
        )
      )}
      {source && (
        <img
          key={source}
          src={source}
          alt={source === loaded ? title : ''}
          draggable={false}
          onLoad={() => setLoaded(source)}
          onError={() => isBroken(source)}
          className={cn(shown, source !== loaded && 'opacity-0')}
        />
      )}
      {usable(detailed) && detailed !== source && (
        <img src={detailed!} alt="" draggable={false} className={shown} />
      )}
    </>
  );
}
