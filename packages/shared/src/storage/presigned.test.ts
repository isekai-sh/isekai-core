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

import { expect, it } from 'vitest';
import { S3StorageService } from './service.js';

it('signs the type and the size of an upload, so that a link stores nothing else', async () => {
  const storage = new S3StorageService({
    endpoint: 'https://storage.test',
    region: 'auto',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
    bucket: 'bucket',
  });
  const link = new URL(await storage.getPresignedUploadUrl('a.png', 'image/png', 4));
  expect(link.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
});
