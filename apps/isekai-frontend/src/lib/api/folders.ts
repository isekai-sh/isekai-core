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

import type {
  CreateGalleryRequest,
  DeviantArtGalleryFolder,
  UpdateGalleryRequest,
} from '@isekai/shared';
import { request } from '@/lib/request';

/** A post in a folder on DeviantArt */
export interface BrowseDeviation {
  deviationId: string;
  title: string;
  url: string;
  thumbUrl: string | null;
  previewUrl: string | null;
  author: {
    username: string;
    avatarUrl: string;
    userId: string;
  };
  stats: {
    favourites: number;
    comments: number;
  };
  publishedTime: string;
  isDownloadable: boolean;
  isMature: boolean;
  category: string | null;
  // Premium/Exclusive content fields
  tierAccess: 'locked' | 'unlocked' | 'locked-subscribed' | null;
  isExclusive: boolean;
  isPremium: boolean;
  printId: string | null;
}

export const galleries = {
  list: (offset = 0, limit = 24) =>
    request<{
      galleries: DeviantArtGalleryFolder[];
      hasMore: boolean;
      nextOffset: number;
    }>(`/galleries/all?offset=${offset}&limit=${limit}&calculate_size=true&ext_preload=true`),
  listAll: async function () {
    let allGalleries: DeviantArtGalleryFolder[] = [];
    let hasMore = true;
    let offset = 0;
    const limit = 50; // Max limit for the API endpoint

    while (hasMore) {
      try {
        const response = await this.list(offset, limit);
        if (response.galleries) {
          allGalleries = allGalleries.concat(response.galleries);
        }
        hasMore = response.hasMore;
        offset = response.nextOffset;
      } catch (error) {
        console.error('Error fetching a page of galleries, stopping pagination.', error);
        hasMore = false; // Stop on error
      }
    }

    return allGalleries;
  },
  get: (id: string, params?: { limit?: number; offset?: number }) => {
    const searchParams = new URLSearchParams();
    searchParams.set('mature_content', 'true');
    searchParams.set('limit', String(params?.limit || 50));
    searchParams.set('offset', String(params?.offset || 0));
    const query = searchParams.toString();
    return request<{ results: any[]; hasMore: boolean; nextOffset: number }>(
      `/galleries/${id}?${query}`
    );
  },
  create: (data: CreateGalleryRequest) =>
    request<DeviantArtGalleryFolder>('/galleries/folders/create', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: UpdateGalleryRequest) =>
    request<DeviantArtGalleryFolder>(`/galleries/folders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) => request<void>(`/galleries/folders/${id}`, { method: 'DELETE' }),
  addItems: (target_folderid: string, deviationids: string[]) =>
    request<{ success: boolean }>('/galleries/folders/copy-deviations', {
      method: 'POST',
      body: JSON.stringify({ target_folderid, deviationids }),
    }),
  removeItems: (folderId: string, deviationids: string[]) =>
    request<void>(`/galleries/folders/${folderId}/deviations`, {
      method: 'DELETE',
      body: JSON.stringify({ deviationids }),
    }),
  reorder: (folderId: string, deviationids: string[]) =>
    request<{ success: boolean }>(`/galleries/folders/${folderId}/deviation-order`, {
      method: 'PATCH',
      body: JSON.stringify({ deviationids }),
    }),
  reorderFolders: (folderids: string[]) =>
    request<{ success: boolean }>('/galleries/folders/order', {
      // One request to DeviantArt for every folder that moved
      timeoutMs: 5 * 60_000,
      method: 'PATCH',
      body: JSON.stringify({ folderids }),
    }),
};
