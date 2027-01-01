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

import { notFound, type Routes } from './server';

export const uploadRoutes: Routes = {
  'POST /uploads/presigned': ({ world }) => {
    const fileId = `file-${++world.counter}`;
    return { uploadUrl: `/api/fake/storage/${fileId}`, fileId, storageKey: fileId };
  },
  // The file itself is thrown away
  'PUT /fake/storage/:id': () => ({}),
  'POST /uploads/complete': ({ data, body }) => {
    const post = data.posts.find(({ id }) => id === body.deviationId);
    if (!post) throw notFound();
    const file = { ...post.fileList[0], id: body.fileId, name: body.originalFilename };
    // A new post comes with one made-up file, which the first real one replaces
    const files = post.fileList.filter(({ id }) => id.startsWith('file-') && id !== file.id);
    post.fileList = [...files, file];
    post.files = post.fileList.length;
    return {};
  },
  'DELETE /uploads/:id': () => undefined,
};
