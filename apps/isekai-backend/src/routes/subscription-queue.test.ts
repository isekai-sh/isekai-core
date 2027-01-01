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

const { publishDeviationNow } = vi.hoisted(() => ({ publishDeviationNow: vi.fn() }));
vi.mock('../queues/deviation-publisher.js', () => ({ publishDeviationNow }));

vi.mock('../db/index.js', () => ({
  prisma: {
    subscriptionQueue: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    automation: { findFirst: vi.fn() },
    deviation: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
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

  beforeEach(() => vi.resetAllMocks());

  async function callRoute(method: string, path: string, req: any, res: any) {
    const route = (subscriptionQueueRouter as any).stack.find(
      (layer: any) => layer.route?.path === path && layer.route?.methods?.[method.toLowerCase()]
    );
    if (!route) throw new Error(`Route not found: ${method} ${path}`);
    await route.route.stack[route.route.stack.length - 1].handle(req, res);
  }

  it('fills a dry-run FIFO queue from Sta.sh-ready drafts by default', async () => {
    (prisma.deviation.findMany as any).mockResolvedValue([{ id: 'dev-1' }]);
    (prisma.subscriptionQueue.createMany as any).mockResolvedValue({ count: 1 });
    const req = createMockRequest({
      user,
      body: { targetTierName: 'Premium', quantity: 1 },
    });
    const res = createMockResponse();

    await callRoute('POST', '/fill', req, res);

    expect(prisma.deviation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: user.id, status: 'draft' }),
        orderBy: { stashedAt: 'asc' },
      })
    );
    expect(prisma.subscriptionQueue.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ deviationId: 'dev-1', dryRun: true })],
      skipDuplicates: true,
    });
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('stores a canonical exact tier set for a multi-tier manual queue fill', async () => {
    (prisma.deviation.findMany as any).mockResolvedValue([{ id: 'dev-1' }]);
    (prisma.subscriptionQueue.createMany as any).mockResolvedValue({ count: 1 });
    const req = createMockRequest({
      user,
      body: {
        targetTierName: 'Grande',
        targetTierNames: ['Tall', 'Grande'],
        quantity: 1,
      },
    });
    const res = createMockResponse();

    await callRoute('POST', '/fill', req, res);

    expect(prisma.subscriptionQueue.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          targetTierName: 'Grande',
          targetTierNames: ['Grande', 'Tall'],
          requiresMultiTier: true,
        }),
      ],
      skipDuplicates: true,
    });
  });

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

  it('stages a fresh draft in Sta.sh before Chrome may claim it', async () => {
    (prisma.deviation.findMany as any)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'draft-1', uploadMode: 'single' }]);
    const tx = {
      deviation: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      subscriptionQueue: { create: vi.fn().mockResolvedValue({}) },
    };
    (prisma.$transaction as any).mockImplementation((callback: any) => callback(tx));
    publishDeviationNow.mockResolvedValue(undefined);
    const req = createMockRequest({
      user,
      body: { targetTierName: 'Tall', quantity: 1, dryRun: true },
    });
    const res = createMockResponse();

    await callRoute('POST', '/fill', req, res);

    expect(tx.deviation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'scheduled', stashOnly: true }),
      })
    );
    expect(tx.subscriptionQueue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ deviationId: 'draft-1', targetTierName: 'Tall' }),
    });
    expect(publishDeviationNow).toHaveBeenCalledWith('draft-1', user.id, 'single');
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

  it('promotes an automation dry run into a live job only after successful verification', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue({
      ...queueItem,
      automationId: 'auto-1',
    });
    (prisma.automation.findFirst as any).mockResolvedValue({
      id: 'auto-1',
      subscriptionTierId: null,
      subscriptionTierName: 'Premium',
      subscriptionTargetTierNames: ['Premium'],
      enabled: true,
    });
    const tx = {
      subscriptionQueue: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      deviation: { update: vi.fn() },
    };
    (prisma.$transaction as any).mockImplementation((callback: any) => callback(tx));
    const req = createMockRequest({
      user,
      params: { id: queueItem.id },
      body: {
        clientId: 'chrome-1',
        result: {
          stashUrl: 'https://www.deviantart.com/stash/0abc',
          selectedTierNames: ['Premium'],
        },
      },
    });
    const res = createMockResponse();

    await callRoute('POST', '/:id/complete', req, res);

    expect(tx.subscriptionQueue.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          automationId: 'auto-1',
          deviationId: 'dev-1',
          targetTierName: 'Premium',
          targetTierNames: ['Premium'],
          requiresMultiTier: false,
          dryRun: false,
        }),
      ],
      skipDuplicates: true,
    });
    expect(tx.deviation.update).not.toHaveBeenCalled();
  });

  it('marks the deviation published only after a live job completes', async () => {
    (prisma.subscriptionQueue.findFirst as any).mockResolvedValue({ ...queueItem, dryRun: false });
    const tx = {
      subscriptionQueue: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      deviation: { update: vi.fn().mockResolvedValue({ stashItemId: '12345' }) },
      deviationFile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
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

  it('rejects duplicate audience names before staging any draft', async () => {
    const req = createMockRequest({
      user,
      body: {
        targetTierName: 'Premium',
        targetTierNames: ['Premium', 'premium'],
        quantity: 1,
      },
    });
    await expect(callRoute('POST', '/fill', req, createMockResponse())).rejects.toThrow(
      'duplicate'
    );
    expect(prisma.deviation.findMany).not.toHaveBeenCalled();
  });

  it('does not stage fresh drafts when filling a live queue without dry-run evidence', async () => {
    vi.mocked(prisma.deviation.findMany).mockResolvedValue([]);
    const res = createMockResponse();
    await callRoute(
      'POST',
      '/fill',
      createMockRequest({
        user,
        body: {
          targetTierName: 'Premium',
          quantity: 1,
          dryRun: false,
        },
      }),
      res
    );
    expect(prisma.deviation.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.deviation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            {
              subscriptionQueues: {
                some: {
                  targetTierName: 'Premium',
                  targetTierNames: { equals: ['Premium'] },
                  dryRun: true,
                  status: 'completed',
                },
              },
            },
          ]),
        }),
      })
    );
    expect(publishDeviationNow).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ created: 0, dryRun: false }));
  });

  it('does not enqueue a fresh draft when another writer wins its reservation', async () => {
    vi.mocked(prisma.deviation.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'draft-1', uploadMode: 'single' }] as never);
    const tx = {
      deviation: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      subscriptionQueue: { create: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation((callback: any) => callback(tx));
    await callRoute(
      'POST',
      '/fill',
      createMockRequest({
        user,
        body: {
          targetTierName: 'Premium',
          quantity: 1,
        },
      }),
      createMockResponse()
    );
    expect(tx.subscriptionQueue.create).not.toHaveBeenCalled();
    expect(publishDeviationNow).not.toHaveBeenCalled();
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
    expect(prisma.subscriptionQueue.updateMany).toHaveBeenCalledTimes(3);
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

  it.each(['/complete', '/fail', '/retry'])(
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

  it.each(['processing', 'completed', 'pending'])('refuses to retry a %s job', async (status) => {
    vi.mocked(prisma.subscriptionQueue.findFirst).mockResolvedValue({
      ...queueItem,
      status,
    } as never);
    await expect(
      callRoute(
        'POST',
        '/:id/retry',
        createMockRequest({ user, params: { id: queueItem.id } }),
        createMockResponse()
      )
    ).rejects.toThrow('Only failed');
    expect(prisma.subscriptionQueue.update).not.toHaveBeenCalled();
  });

  it.each(['failed', 'needs_attention'])(
    'resets the lease and attempts when retrying a %s job',
    async (status) => {
      vi.mocked(prisma.subscriptionQueue.findFirst).mockResolvedValue({
        ...queueItem,
        status,
      } as never);
      vi.mocked(prisma.subscriptionQueue.update).mockResolvedValue({
        ...queueItem,
        status: 'pending',
      } as never);
      const res = createMockResponse();
      await callRoute(
        'POST',
        '/:id/retry',
        createMockRequest({ user, params: { id: queueItem.id } }),
        res
      );
      expect(prisma.subscriptionQueue.update).toHaveBeenCalledWith({
        where: { id: queueItem.id },
        data: {
          status: 'pending',
          attempts: 0,
          processingBy: null,
          lockedAt: null,
          errorMessage: null,
          errorDetails: undefined,
        },
      });
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending' }));
    }
  );
});
