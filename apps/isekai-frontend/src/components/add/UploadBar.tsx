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

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { cancelUpload, closeUpload, retryFailed, type Upload } from './upload-queue';

/**
 * How far the uploads are. Below the bars of the pages, which make room for it with
 * `--upload-bar`, its height while it is there.
 */
export function UploadBar({ uploads }: { uploads: Upload[] }) {
  const bar = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const measure = () =>
      root.style.setProperty('--upload-bar', `${bar.current?.offsetHeight ?? 0}px`);
    const observer = new ResizeObserver(measure);
    observer.observe(bar.current!);
    measure();
    return () => {
      observer.disconnect();
      root.style.removeProperty('--upload-bar');
    };
  }, []);

  const files = uploads.flatMap((upload) => upload.files);
  const added = files.filter(({ state }) => state === 'added').length;
  const failed = files.filter(({ state }) => state === 'failed');
  const going = uploads.filter(({ isOver }) => !isOver);
  const broken = uploads.filter((upload) => upload.files.some(({ state }) => state === 'failed'));
  // Sending is most of the work, and the rest is done when the post is there
  const done = files.reduce(
    (sum, { state, progress }) =>
      sum + (state === 'added' || state === 'failed' ? 1 : progress * 0.8),
    0
  );

  return (
    <div
      ref={bar}
      role="region"
      aria-label="Upload"
      className="fixed inset-x-0 bottom-16 z-20 border-t bg-popover px-4 py-3 lg:bottom-0 lg:left-[216px]"
    >
      <div className="mx-auto flex max-w-[1168px] flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm" aria-live="polite">
          {going.length > 0
            ? `Adding ${added} of ${files.length}`
            : `${added} of ${files.length} added`}
          {failed.length > 0 && (
            <span className="text-amber-300">
              . {failed.length} {failed.length === 1 ? 'was' : 'were'} not
            </span>
          )}
        </p>
        {going.length > 0 && (
          <Progress
            value={(done / files.length) * 100}
            aria-label="Upload"
            className="order-last h-1.5 w-full sm:order-none sm:w-auto sm:flex-1"
          />
        )}
        <div className="ml-auto flex gap-2">
          {failed.length > 0 && (
            <>
              <Button
                variant="ghost"
                className="h-11 px-3 lg:h-9"
                aria-expanded={isOpen}
                onClick={() => setOpen(!isOpen)}
              >
                {isOpen ? 'Hide' : 'See why'}
              </Button>
              <Button
                variant="outline"
                className="h-11 px-3 lg:h-9"
                onClick={() => broken.forEach(({ id }) => retryFailed(id))}
              >
                Retry
              </Button>
            </>
          )}
          {going.length > 0 ? (
            <Button
              variant="outline"
              className="h-11 px-3 lg:h-9"
              onClick={() => going.forEach(({ id }) => cancelUpload(id))}
            >
              Cancel
            </Button>
          ) : (
            <Button
              variant="outline"
              className="h-11 px-3 lg:h-9"
              onClick={() => uploads.forEach(({ id }) => closeUpload(id))}
            >
              Close
            </Button>
          )}
        </div>
        {isOpen && failed.length > 0 && (
          <ul className="max-h-40 w-full overflow-y-auto text-sm">
            {failed.map(({ id, name, error }) => (
              <li key={id} className="[overflow-wrap:anywhere]">
                {name}: {error}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
