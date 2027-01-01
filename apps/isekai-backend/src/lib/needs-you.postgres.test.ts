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
 * What Home asks the database, on a real Postgres. Needs an empty, migrated database:
 *   INTEGRATION_DATABASE_URL=postgresql://... pnpm --filter isekai-backend exec vitest run needs-you
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const databaseUrl = vi.hoisted(() => {
  const url = process.env.INTEGRATION_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
vi.mock('./agent-request-rows.js', () => ({
  listRequests: async () => ({ items: [], next: null }),
}));
vi.mock('./upload-service.js', () => ({ getPublicUrl: (key: string) => key }));
vi.mock('../queues/deviation-publisher.js', () => ({}));

const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

describe.skipIf(!databaseUrl)('what needs an account', () => {
  let prisma: any;
  let needsYou: typeof import('./needs-you.js').needsYou;

  /** One of everything, and the same again in a way that needs nobody. */
  async function addAccount(id: string) {
    await prisma.user.create({
      data: {
        id,
        deviantartId: id,
        username: id,
        accessToken: 'x',
        refreshToken: 'x',
        tokenExpiresAt: new Date(),
        refreshTokenExpiresAt: ago(-HOUR),
      },
    });
    for (const status of ['failed', 'completed'] as const) {
      const post = await prisma.deviation.create({
        data: { userId: id, title: status, status: 'published', publishedAt: new Date() },
      });
      await prisma.saleQueue.create({
        data: { userId: id, deviationId: post.id, price: 500, status },
      });
    }
    const servers = [
      { name: 'silent', unreachableSince: ago(HOUR), isUsed: true },
      { name: 'just restarting', unreachableSince: ago(60_000), isUsed: true },
      { name: 'not used', unreachableSince: ago(HOUR), isUsed: false },
      { name: 'turned off', unreachableSince: ago(HOUR), isUsed: true, enabled: false },
    ];
    for (const { isUsed, ...server } of servers) {
      const connection = await prisma.comfyConnection.create({
        data: { userId: id, baseUrl: 'http://comfy.test', ...server },
      });
      await prisma.generationRecipe.create({
        data: {
          userId: id,
          connectionId: connection.id,
          name: `on ${server.name}`,
          enabled: isUsed,
          workflow: {},
          workflowHash: 'x',
          // One that is off needs nobody
          ...(server.name === 'silent' || !isUsed
            ? { pausedAt: new Date(), pauseReason: `${id} ran out of memory` }
            : {}),
        },
      });
    }
  }

  beforeAll(async () => {
    ({ prisma } = await import('../db/index.js'));
    ({ needsYou } = await import('./needs-you.js'));
    await addAccount('artist');
    await addAccount('other');
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('is only its own, and only what somebody can act on', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { items } = await needsYou('artist');
    expect(items).toMatchObject([
      { type: 'sales_failed', count: 1 },
      { type: 'generator_paused', name: 'on silent', reason: 'artist ran out of memory' },
      { type: 'comfy_silent', name: 'silent' },
    ]);
  });

  it('is the connection first once DeviantArt no longer accepts it', async () => {
    await prisma.user.update({
      where: { id: 'artist' },
      data: { deviantArtAuthState: 'reauth_required' },
    });
    expect((await needsYou('artist')).items[0]).toEqual({ type: 'reconnect' });
    expect((await needsYou('other')).items[0]).toMatchObject({ type: 'sales_failed' });
  });
});
