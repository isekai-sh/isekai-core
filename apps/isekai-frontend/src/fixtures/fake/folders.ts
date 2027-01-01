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

import { aPicture, inDays } from '../rows';
import { notFound, type Routes } from './server';

export const folderRoutes: Routes = {
  'GET /galleries/all': ({ data, query }) => {
    const offset = Number(query.get('offset') ?? 0);
    const end = offset + Number(query.get('limit') ?? 24);
    return {
      galleries: data.folders.slice(offset, end),
      hasMore: end < data.folders.length,
      nextOffset: end,
    };
  },
  'GET /galleries/:id': ({ data, params, now }) => {
    const folder = data.folders.find(({ folderid }) => folderid === params.id);
    if (!folder) throw notFound();
    return {
      results: Array.from({ length: folder.size ?? 0 }, (_, index) => ({
        deviationId: `${params.id}-${index}`,
        title: `${folder.name} ${index + 1}`,
        url: 'https://www.deviantart.com/example',
        thumbUrl: aPicture(`${folder.name}${index}`),
        previewUrl: aPicture(`${folder.name}${index}`),
        author: { username: data.account.username, avatarUrl: '', userId: '' },
        stats: { favourites: index * 3, comments: index },
        publishedTime: inDays(-index, now),
        isDownloadable: false,
        isMature: false,
        category: null,
        tierAccess: null,
        isExclusive: false,
        isPremium: false,
        printId: null,
      })),
      hasMore: false,
      nextOffset: 0,
    };
  },
  'POST /galleries/folders/create': ({ data, body, world }) => {
    const folder = { folderid: `folder-${++world.counter}`, parent: null, size: 0, ...body };
    data.folders.push({ description: '', name: body.folder ?? body.name, ...folder });
    return data.folders.at(-1);
  },
  'PATCH /galleries/folders/order': ({ data, body }) => {
    const order: string[] = body.folderids;
    data.folders.sort((a, b) => order.indexOf(a.folderid) - order.indexOf(b.folderid));
    return { success: true };
  },
  'PATCH /galleries/folders/:id': ({ data, params, body }) => {
    const folder = data.folders.find(({ folderid }) => folderid === params.id);
    if (!folder) throw notFound();
    return Object.assign(folder, body);
  },
  'DELETE /galleries/folders/:id': ({ data, params }) => {
    data.folders = data.folders.filter(({ folderid }) => folderid !== params.id);
    return undefined;
  },
};
