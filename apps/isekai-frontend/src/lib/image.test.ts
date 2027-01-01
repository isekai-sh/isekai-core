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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALLOWED_MIME_TYPES, MAX_FILE_SIZE } from '@isekai/shared/storage';
import { MAX_UPLOAD_BYTES, sizeOf, UPLOAD_TYPES, uploadType, whyNotUsable } from './image';

const file = (name: string, type: string, size = 10) => {
  const made = new File(['x'], name, { type });
  Object.defineProperty(made, 'size', { value: size });
  return made;
};

describe('files that can be uploaded', () => {
  it('are the same ones that the server takes', () => {
    expect([...UPLOAD_TYPES].sort()).toEqual([...ALLOWED_MIME_TYPES].sort());
    expect(MAX_UPLOAD_BYTES).toBe(MAX_FILE_SIZE);
  });

  it('are known by their name if the system does not say the type', () => {
    expect(uploadType(file('clip.MOV', ''))).toBe('video/quicktime');
    expect(uploadType(file('notes', ''))).toBeNull();
  });

  it.each([
    [file('old.bmp', 'image/bmp'), 'wrong type', 'BMP is not supported. Save it as PNG or JPEG.'],
    [file('a.heic', 'image/heic'), 'wrong type', 'HEIC is not supported. Save it as PNG or JPEG.'],
    [file('a.pdf', 'application/pdf'), 'wrong type', /^PDF is not supported. Use PNG/],
    [file('a.png', 'image/png', 0), 'empty', 'The file is empty.'],
    [
      file('a.png', 'image/png', MAX_UPLOAD_BYTES + 1),
      'too large',
      'It has 51 MB. The limit is 50 MB.',
    ],
  ])('a wrong one says why (FL7, H4)', (wrong, short, text) => {
    expect(whyNotUsable(wrong)).toEqual({
      short,
      text: typeof text === 'string' ? text : expect.stringMatching(text),
    });
  });

  it('a good one has no reason', () => {
    expect(whyNotUsable(file('a.png', 'image/png', MAX_UPLOAD_BYTES))).toBeNull();
  });
});

describe('sizeOf (H5)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const stubImage = (behave: (image: any) => void) =>
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 640;
        naturalHeight = 480;
        set src(_: string) {
          queueMicrotask(() => behave(this));
        }
      }
    );

  it('reads width and height', async () => {
    stubImage((image) => image.onload());
    expect(await sizeOf('blob:1', 'image/png')).toEqual({ width: 640, height: 480 });
  });

  it('leaves them out for a file that cannot be read', async () => {
    stubImage((image) => image.onerror());
    expect(await sizeOf('blob:1', 'image/png')).toEqual({});
  });

  it('gives up after 10 seconds', async () => {
    vi.useFakeTimers();
    stubImage(() => {});
    const size = sizeOf('blob:1', 'image/png');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await size).toEqual({});
  });
});
