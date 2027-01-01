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

import type { CreateGalleryRequest, DeviantArtGalleryFolder } from '@isekai/shared';
import { request } from '@/lib/request';
import { json } from './query';

/** A post in a folder, as DeviantArt sends it */
export interface FolderPost {
  deviationid: string;
  title?: string;
  url: string;
  thumbs?: { src: string }[];
  preview?: { src: string };
  content?: { src: string };
  is_mature?: boolean;
}

export interface FolderChanges {
  foldername?: string;
  /** Empty clears it */
  description?: string;
}

/** The most DeviantArt gives at once */
const FOLDERS_PER_PAGE = 50;
const POSTS_PER_PAGE = 24;

interface FolderPage {
  galleries: DeviantArtGalleryFolder[];
  hasMore: boolean;
  nextOffset: number;
}

const path = (id: string) => `/galleries/folders/${encodeURIComponent(id)}`;

export const galleries = {
  /** Every folder. A page that fails fails the whole list, so none is taken for complete. */
  all: async () => {
    const folders: DeviantArtGalleryFolder[] = [];
    let offset = 0;
    for (;;) {
      const page = await request<FolderPage>(
        `/galleries/all?offset=${offset}&limit=${FOLDERS_PER_PAGE}`
      );
      folders.push(...page.galleries);
      if (!page.hasMore || !(page.nextOffset > offset)) return folders;
      offset = page.nextOffset;
    }
  },
  posts: (id: string, offset: number) =>
    request<{ results: FolderPost[]; hasMore: boolean; nextOffset: number }>(
      `/galleries/${encodeURIComponent(id)}?limit=${POSTS_PER_PAGE}&offset=${offset}`
    ),
  create: (data: CreateGalleryRequest) =>
    request<DeviantArtGalleryFolder>('/galleries/folders/create', json('POST', data)),
  update: (id: string, changes: FolderChanges) => request<void>(path(id), json('PATCH', changes)),
  delete: (id: string) => request<void>(path(id), json('DELETE')),
  reorder: (folderids: string[]) =>
    request<{ success: boolean }>('/galleries/folders/order', {
      // One request to DeviantArt for every folder that moved
      timeoutMs: 5 * 60_000,
      ...json('PATCH', { folderids }),
    }),
};
