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

/**
 * "Publish now" on a real Postgres. Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... \
 *     pnpm --filter isekai-backend exec vitest run publish-while-paused
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const queue = vi.hoisted(() => ({ publishDeviationNow: vi.fn() }));
vi.mock('../queues/deviation-publisher.js', () => queue);
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

describe.skipIf(!databaseUrl)('publishing now', () => {
  let prisma: any;
  const clear = () => prisma.$executeRawUnsafe('TRUNCATE users, deviations, automations CASCADE');

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    await clear();
  });
  afterAll(async () => {
    await clear();
    await prisma.$disconnect();
  });

  it('is refused while posting is paused, and works after it', async () => {
    const { publishPostNow, withFiles } = await import('./deviation-actions.js');
    await prisma.user.create({
      data: {
        id: 'artist',
        deviantartId: 'artist',
        username: 'artist',
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: new Date(),
        postingPausedAt: new Date(),
      },
    });
    const file = { originalFilename: 'a.png', storageKey: 'a', storageUrl: 'a' };
    const post = await prisma.deviation.create({
      data: {
        userId: 'artist',
        title: 'Title',
        files: { create: { ...file, mimeType: 'image/png', fileSize: 1 } },
      },
      include: withFiles,
    });
    await expect(publishPostNow(post)).rejects.toMatchObject({
      statusCode: 409,
      code: 'posting_paused',
    });
    expect(await prisma.deviation.findFirst()).toMatchObject({ status: 'draft' });
    expect(queue.publishDeviationNow).not.toHaveBeenCalled();

    await prisma.user.updateMany({ data: { postingPausedAt: null } });
    await publishPostNow(post);
    expect(queue.publishDeviationNow).toHaveBeenCalledOnce();
  });
});
