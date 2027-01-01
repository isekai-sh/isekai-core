/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockRequest, createMockResponse } from '../test-helpers/express-mock.js';
import { subscriptionQueueRouter } from './subscription-queue.js';

// Checks that lead to a submission, pauses and stuck jobs: lib/engine.postgres.test.ts
vi.mock('../queues/deviation-publisher.js', () => ({}));

vi.mock('../db/index.js', () => ({
  prisma: {
    subscriptionQueue: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    automation: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { prisma } from '../db/index.js';

describe('subscription queue routes', () => {
  const user = { id: 'user-1', username: 'testartist', deviantartId: 'da-1' };
  const queueItem = {
    id: 'queue-1',
    userId: user.id,
    deviationId: 'dev-1',
    automationId: null,
    targetTierId: null,
    targetTierName: 'Premium',
    targetTierNames: ['Premium'],
    requiresMultiTier: false,
    dryRun: true,
    idempotencyKey: 'key',
    status: 'processing',
    attempts: 1,
    lastAttemptAt: new Date(),
    processingBy: 'chrome-1',
    lockedAt: new Date(),
    completedAt: null,
    errorMessage: null,
    errorDetails: null,
    result: null,
    screenshotKey: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    user: { username: 'testartist' },
    deviation: {
      id: 'dev-1',
      title: 'Canary',
      stashItemId: '12345',
      files: [],
    },
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.subscriptionQueue.updateMany).mockResolvedValue({ count: 0 });
  });

  async function callRoute(method: string, path: string, req: any, res: any) {
    const route = (subscriptionQueueRouter as any).stack.find(
      (layer: any) => layer.route?.path === path && layer.route?.methods?.[method.toLowerCase()]
    );
    if (!route) throw new Error(`Route not found: ${method} ${path}`);
    await route.route.stack[route.route.stack.length - 1].handle(req, res);
  }

  it('claims and serializes a pending job for one Chrome client', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue({ id: 'queue-1' });
    (prisma.subscriptionQueue.updateMany as any).mockResolvedValue({ count: 1 });
    (prisma.subscriptionQueue.findUnique as any).mockResolvedValue(queueItem);
    const req = createMockRequest({ user, query: { clientId: 'chrome-1' } });
    const res = createMockResponse();

    await callRoute('GET', '/next', req, res);

    expect(prisma.subscriptionQueue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              deviation: expect.objectContaining({ status: 'draft', stashItemId: { not: null } }),
            },
          ]),
        }),
        orderBy: [{ deviation: { stashedAt: 'desc' } }, { createdAt: 'asc' }],
      })
    );

    expect(res.json).toHaveBeenCalledWith({
      item: expect.objectContaining({
        type: 'subscription_tier',
        dryRun: true,
        expectedUsername: 'testartist',
        targetTier: { id: null, name: 'Premium' },
        targetTiers: [{ name: 'Premium' }],
      }),
    });
  });

  it('does not offer multi-tier work to a client without the capability', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue(null);
    const req = createMockRequest({ user, query: { clientId: 'old-chrome' } });
    const res = createMockResponse();

    await callRoute('GET', '/next', req, res);

    expect(prisma.subscriptionQueue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ requiresMultiTier: false }),
      })
    );
  });

  it('allows a capable client to claim and serialize multi-tier work', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValueOnce({ id: 'queue-1' });
    (prisma.subscriptionQueue.updateMany as any).mockResolvedValue({ count: 1 });
    (prisma.subscriptionQueue.findUnique as any).mockResolvedValue({
      ...queueItem,
      targetTierName: 'Grande',
      targetTierNames: ['Grande', 'Tall'],
      requiresMultiTier: true,
    });
    const req = createMockRequest({
      user,
      query: { clientId: 'new-chrome', capabilities: 'subscription_multi_tier_v1' },
    });
    const res = createMockResponse();

    await callRoute('GET', '/next', req, res);

    expect(prisma.subscriptionQueue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ requiresMultiTier: false }),
      })
    );
    expect(res.json).toHaveBeenCalledWith({
      item: expect.objectContaining({
        targetTiers: [{ name: 'Grande' }, { name: 'Tall' }],
      }),
    });
  });

  it('includes the Sta.sh URL verified by a completed dry run in a live job', async () => {
    (prisma.subscriptionQueue.findFirst as any)
      .mockResolvedValueOnce({ id: 'queue-live' })
      .mockResolvedValueOnce({ result: { stashUrl: 'https://www.deviantart.com/stash/0abc' } });
    (prisma.subscriptionQueue.updateMany as any).mockResolvedValue({ count: 1 });
    (prisma.subscriptionQueue.findUnique as any).mockResolvedValue({
      ...queueItem,
      id: 'queue-live',
      dryRun: false,
    });
    const req = createMockRequest({ user, query: { clientId: 'chrome-1' } });
    const res = createMockResponse();

    await callRoute('GET', '/next', req, res);

    expect(res.json).toHaveBeenCalledWith({
      item: expect.objectContaining({
        dryRun: false,
        deviation: expect.objectContaining({
          verifiedStashUrl: 'https://www.deviantart.com/stash/0abc',
        }),
      }),
    });
  });

  it('derives the canonical Sta.sh URL for a live job after the automation canary passed', async () => {
    (prisma.subscriptionQueue.findFirst as any)
      .mockResolvedValueOnce({ id: 'queue-live' })
      .mockResolvedValueOnce(null);
    (prisma.subscriptionQueue.updateMany as any).mockResolvedValue({ count: 1 });
    (prisma.subscriptionQueue.findUnique as any).mockResolvedValue({
      ...queueItem,
      id: 'queue-live',
      dryRun: false,
    });
    const req = createMockRequest({ user, query: { clientId: 'chrome-1' } });
    const res = createMockResponse();

    await callRoute('GET', '/next', req, res);

    expect(res.json).toHaveBeenCalledWith({
      item: expect.objectContaining({
        dryRun: false,
        deviation: expect.objectContaining({
          verifiedStashUrl: 'https://www.deviantart.com/stash/09ix',
        }),
      }),
    });
  });

  it('does not mark the deviation published after a dry run', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue(queueItem);
    const tx = {
      subscriptionQueue: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      deviation: { update: vi.fn() },
    };
    (prisma.$transaction as any).mockImplementation((callback: any) => callback(tx));
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: {
        clientId: 'chrome-1',
        result: { matchedBy: 'stash_item_id', selectedTierNames: ['Premium'] },
      },
    });
    const res = createMockResponse();

    await callRoute('POST', '/:id/complete', req, res);

    expect(tx.deviation.update).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(204);
  });

  it.each([
    ['in another order', ['Tall', 'Grande'], true],
    ['others by now', ['Tall', 'Venti'], false],
  ])(
    'sends a checked image only if its automation has the same tiers: %s',
    async (_, saved, isSent) => {
      const job = { ...queueItem, automationId: 'a1', targetTierName: 'Tall' };
      (prisma.subscriptionQueue.findFirst as any).mockResolvedValue({
        ...job,
        targetTierNames: ['Grande', 'Tall'],
      });
      (prisma.automation.findFirst as any).mockResolvedValue({
        subscriptionTargetTierNames: saved,
      });
      const createMany = vi.fn().mockResolvedValue({ count: 1 });
      const tx = {
        subscriptionQueue: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), createMany },
      };
      (prisma.$transaction as any).mockImplementation((callback: any) => callback(tx));
      await callRoute(
        'POST',
        '/:id/complete',
        createMockRequest({
          user,
          params: { id: job.id },
          body: { clientId: 'chrome-1', result: { selectedTierNames: ['Grande', 'Tall'] } },
        }),
        createMockResponse()
      );
      expect(createMany).toHaveBeenCalledTimes(isSent ? 1 : 0);
    }
  );

  it('marks the deviation published only after a live job completes', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue({ ...queueItem, dryRun: false });
    const tx = {
      subscriptionQueue: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      deviation: { update: vi.fn().mockResolvedValue({ stashItemId: '12345' }) },
      deviationFile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      automationExecutionLog: { updateMany: vi.fn() },
    };
    (prisma.$transaction as any).mockImplementation((callback: any) => callback(tx));
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: {
        clientId: 'chrome-1',
        result: { selectedTierNames: ['Premium'], submitted: true, leftStash: true },
      },
    });
    const res = createMockResponse();

    await callRoute('POST', '/:id/complete', req, res);

    expect(tx.deviation.update).toHaveBeenCalledWith({
      where: { id: 'dev-1' },
      data: expect.objectContaining({ status: 'published', postCountIncremented: true }),
    });
    expect(tx.deviationFile.updateMany).toHaveBeenCalledWith({
      where: { deviationId: 'dev-1', stashItemId: '12345' },
      data: { publishState: 'published' },
    });
  });

  it('rejects completion when the browser reports a different tier set', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue({
      ...queueItem,
      targetTierName: 'Grande',
      targetTierNames: ['Grande', 'Tall'],
      requiresMultiTier: true,
    });
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: {
        clientId: 'chrome-1',
        result: { selectedTierNames: ['Grande'], submitted: true, leftStash: true },
      },
    });

    await expect(callRoute('POST', '/:id/complete', req, createMockResponse())).rejects.toThrow(
      'exact target tier set'
    );
  });

  it('parks unsafe selector failures for human attention without retrying', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue(queueItem);
    (prisma.subscriptionQueue.updateMany as any).mockResolvedValue({ count: 1 });
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: {
        clientId: 'chrome-1',
        errorMessage: 'Could not safely map item',
        needsAttention: true,
      },
    });
    const res = createMockResponse();

    await callRoute('POST', '/:id/fail', req, res);

    expect(prisma.subscriptionQueue.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: queueItem.id,
          userId: user.id,
          status: 'processing',
          processingBy: 'chrome-1',
          lockedAt: queueItem.lockedAt,
        },
        data: expect.objectContaining({ status: 'needs_attention' }),
      })
    );
    expect(res.json).toHaveBeenCalledWith({ willRetry: false, needsAttention: true });
  });

  it('does not overwrite a job when the lease changes during failure reporting', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue(queueItem);
    (prisma.subscriptionQueue.updateMany as any).mockResolvedValue({ count: 0 });
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: { clientId: 'chrome-1', errorMessage: 'Transient browser failure' },
    });
    const res = createMockResponse();

    await expect(callRoute('POST', '/:id/fail', req, res)).rejects.toThrow('lease was lost');
    expect(res.json).not.toHaveBeenCalled();
  });

  it('serializes the same UTF-8 title prefix that the publisher uploaded', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue({ id: queueItem.id });
    (prisma.subscriptionQueue.updateMany as any).mockResolvedValue({ count: 1 });
    (prisma.subscriptionQueue.findUnique as any).mockResolvedValue({
      ...queueItem,
      deviation: { ...queueItem.deviation, title: '界'.repeat(20) },
    });
    const res = createMockResponse();

    await callRoute(
      'GET',
      '/next',
      createMockRequest({ user, query: { clientId: 'chrome-1' } }),
      res
    );
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({
          deviation: expect.objectContaining({ title: '界'.repeat(16) }),
        }),
      })
    );
  });

  it('rejects completion from a client that does not own the lease', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue(queueItem);
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: { clientId: 'other-chrome' },
    });

    await expect(callRoute('POST', '/:id/complete', req, createMockResponse())).rejects.toThrow(
      'lease is no longer owned'
    );
  });

  it('lists only the current account with bounded pagination and thumbnail metadata', async () => {
    vi.mocked(prisma.subscriptionQueue.findMany).mockResolvedValue([
      {
        ...queueItem,
        completedAt: new Date('2026-01-01T00:00:00Z'),
        deviation: {
          ...queueItem.deviation,
          files: [
            {
              storageUrl: 'https://example.com/original.png',
              variants: [{ width: 400, storageUrl: 'https://example.com/thumbnail.webp' }],
            },
          ],
        },
      },
    ] as never);
    vi.mocked(prisma.subscriptionQueue.count).mockResolvedValue(51);
    const res = createMockResponse();

    await callRoute(
      'GET',
      '/',
      createMockRequest({ user, query: { page: '2', status: 'processing' } }),
      res
    );

    expect(prisma.subscriptionQueue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: user.id, status: 'processing' },
        skip: 50,
        take: 50,
      })
    );
    expect(prisma.subscriptionQueue.count).toHaveBeenCalledWith({
      where: { userId: user.id, status: 'processing' },
    });
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        total: 51,
        page: 2,
        limit: 50,
        items: [
          expect.objectContaining({
            completedAt: '2026-01-01T00:00:00.000Z',
            deviation: expect.objectContaining({
              thumbnailUrl: 'https://example.com/thumbnail.webp',
            }),
          }),
        ],
      })
    );
  });

  it("stops after bounded claim contention without returning another client's job", async () => {
    vi.mocked(prisma.subscriptionQueue.findFirst).mockResolvedValue(queueItem as never);
    vi.mocked(prisma.subscriptionQueue.updateMany).mockResolvedValue({ count: 0 });
    const res = createMockResponse();
    await callRoute(
      'GET',
      '/next',
      createMockRequest({ user, query: { clientId: 'chrome-1' } }),
      res
    );
    const claims = vi
      .mocked(prisma.subscriptionQueue.updateMany)
      .mock.calls.filter(([{ data }]) => data.status === 'processing');
    expect(claims).toHaveLength(3);
    expect(prisma.subscriptionQueue.findUnique).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ item: null, message: 'Queue claim contention' });
  });

  it.each([0, 1])(
    'renews a heartbeat only for its account and lease owner (updated=%i)',
    async (count) => {
      vi.mocked(prisma.subscriptionQueue.updateMany).mockResolvedValue({ count });
      const req = createMockRequest({
        user,
        params: { id: queueItem.id },
        body: { clientId: 'chrome-1' },
      });
      const res = createMockResponse();
      const result = callRoute('POST', '/:id/heartbeat', req, res);
      if (count) {
        await result;
        expect(res.status).toHaveBeenCalledWith(204);
      } else {
        await expect(result).rejects.toThrow('lease is no longer owned');
      }
      expect(prisma.subscriptionQueue.updateMany).toHaveBeenCalledWith({
        where: {
          id: queueItem.id,
          userId: user.id,
          status: 'processing',
          processingBy: 'chrome-1',
        },
        data: { lockedAt: expect.any(Date) },
      });
    }
  );

  it.each([
    undefined,
    { selectedTierNames: ['Premium'] },
    {
      selectedTierNames: ['Premium'],
      submitted: true,
      leftStash: false,
    },
  ])('rejects live completion without the full submission evidence', async (result) => {
    vi.mocked(prisma.subscriptionQueue.findFirst).mockResolvedValue({
      ...queueItem,
      dryRun: false,
    } as never);
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: { clientId: 'chrome-1', result },
    });
    await expect(callRoute('POST', '/:id/complete', req, createMockResponse())).rejects.toThrow();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not publish when a completion loses the lease inside its transaction', async () => {
    vi.mocked(prisma.subscriptionQueue.findFirst).mockResolvedValue({
      ...queueItem,
      dryRun: false,
    } as never);
    const tx = {
      subscriptionQueue: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      deviation: { update: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation((callback: any) => callback(tx));
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: {
        clientId: 'chrome-1',
        result: { selectedTierNames: ['Premium'], submitted: true, leftStash: true },
      },
    });
    await expect(callRoute('POST', '/:id/complete', req, createMockResponse())).rejects.toThrow(
      'lease was lost'
    );
    expect(tx.deviation.update).not.toHaveBeenCalled();
  });

  it.each(['/complete', '/fail'])(
    'rejects missing or cross-account jobs for %s',
    async (suffix) => {
      vi.mocked(prisma.subscriptionQueue.findFirst).mockResolvedValue(null);
      const req = createMockRequest({
        user,
        params: { id: queueItem.id },
        body: {
          clientId: 'chrome-1',
          errorMessage: 'Browser unavailable',
        },
      });
      await expect(callRoute('POST', `/:id${suffix}`, req, createMockResponse())).rejects.toThrow(
        'not found'
      );
      expect(prisma.subscriptionQueue.findFirst).toHaveBeenCalledWith({
        where: { id: queueItem.id, userId: user.id },
      });
    }
  );
});
