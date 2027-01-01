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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/index.js', () => ({
  prisma: {
    deviation: { groupBy: vi.fn(), count: vi.fn() },
    saleQueue: { groupBy: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
    automation: { groupBy: vi.fn() },
    comfyConnection: { findMany: vi.fn() },
    generationRun: { findMany: vi.fn() },
  },
}));

import { prisma } from '../db/index.js';
import { curationScopeFilter } from '../lib/curation-status.js';
import { dashboardRouter } from './dashboard.js';

const mockDeviationGroupBy = vi.mocked(prisma.deviation.groupBy);
const mockDeviationCount = vi.mocked(prisma.deviation.count);
const mockSaleQueueGroupBy = vi.mocked(prisma.saleQueue.groupBy);
const mockSaleQueueCount = vi.mocked(prisma.saleQueue.count);
const mockSaleQueueFindFirst = vi.mocked(prisma.saleQueue.findFirst);
const mockAutomationGroupBy = vi.mocked(prisma.automation.groupBy);
const mockConnectionFindMany = vi.mocked(prisma.comfyConnection.findMany);
const mockGenerationRunFindMany = vi.mocked(prisma.generationRun.findMany);

const NOW = new Date('2026-09-04T08:00:00.000Z');
const USER_ID = 'user-123';

async function callOverview() {
  const layer = dashboardRouter.stack.find((candidate) => candidate.route?.path === '/overview');
  if (!layer?.route) throw new Error('Dashboard overview route not found');

  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  const response = { json: vi.fn(), set: vi.fn() };
  await handler({ user: { id: USER_ID } }, response, vi.fn());
  expect(response.set).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  return response.json.mock.calls[0][0];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);

  mockDeviationGroupBy.mockResolvedValue([]);
  mockDeviationCount.mockResolvedValue(0);
  mockSaleQueueGroupBy.mockResolvedValue([]);
  mockSaleQueueCount.mockResolvedValue(0);
  mockSaleQueueFindFirst.mockResolvedValue(null);
  mockAutomationGroupBy.mockResolvedValue([]);
  mockConnectionFindMany.mockResolvedValue([]);
  mockGenerationRunFindMany.mockResolvedValue([]);
});

describe('GET /api/dashboard/overview', () => {
  it('counts the posts on each page and uses rolling windows for the rest', async () => {
    mockDeviationGroupBy.mockResolvedValue([
      { status: 'review', _count: { _all: 3 } },
      { status: 'scheduled', _count: { _all: 5 } },
      { status: 'publishing', _count: { _all: 1 } },
      { status: 'failed', _count: { _all: 2 } },
    ] as never);
    mockDeviationCount
      .mockResolvedValueOnce(7)
      .mockResolvedValueOnce(11)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(16);
    mockSaleQueueGroupBy.mockResolvedValue([
      { status: 'pending', _count: { _all: 6 } },
      { status: 'processing', _count: { _all: 1 } },
    ] as never);
    mockSaleQueueCount.mockResolvedValue(8);
    mockAutomationGroupBy.mockResolvedValue([
      { enabled: true, _count: { _all: 3 } },
      { enabled: false, _count: { _all: 2 } },
    ] as never);
    mockSaleQueueFindFirst.mockResolvedValue({
      createdAt: new Date('2026-09-03T10:00:00.000Z'),
    } as never);

    const body = await callOverview();

    expect(body.counts).toEqual({
      review: 3,
      uncurated: 7,
      curatedDrafts: 11,
      scheduled: 6, // The Scheduled page lists the one being published too
      failed: 2,
      published24Hours: 4,
      published7Days: 16,
      salePending: 6,
      saleProcessing: 1,
      saleFailed: 8,
    });
    expect(body.automations).toEqual({ total: 5, enabled: 3 });
    expect(body.oldestPendingSaleAt).toBe('2026-09-03T10:00:00.000Z');
    expect(body.generatedAt).toBe(NOW.toISOString());

    expect(mockDeviationCount).toHaveBeenNthCalledWith(1, {
      where: { userId: USER_ID, status: 'draft', ...curationScopeFilter('uncurated') },
    });
    expect(mockDeviationCount).toHaveBeenNthCalledWith(2, {
      where: { userId: USER_ID, status: 'draft', ...curationScopeFilter('curated') },
    });
    // However long ago they failed: they wait until the artist does something
    expect(mockDeviationGroupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: USER_ID,
          status: { in: ['review', 'scheduled', 'uploading', 'publishing', 'failed'] },
        },
      })
    );
    expect(mockSaleQueueCount).toHaveBeenCalledWith({
      where: {
        userId: USER_ID,
        status: 'failed',
        updatedAt: { gte: new Date('2026-09-03T08:00:00.000Z'), lte: NOW },
      },
    });
  });

  it('returns exact connection, generator, and active-run summaries', async () => {
    mockConnectionFindMany.mockResolvedValue([
      {
        id: 'connection-1',
        name: 'Workstation',
        baseUrl: 'http://10.10.10.24:8188',
        enabled: true,
        lastOkAt: new Date('2026-09-04T07:00:00.000Z'),
        unreachableSince: new Date('2026-09-04T07:01:00.000Z'),
        lastError: 'No answer within 5 seconds',
        recipes: [
          { enabled: true, pausedAt: new Date(), _count: { runs: 1 } },
          { enabled: false, pausedAt: null, _count: { runs: 0 } },
        ],
      },
      {
        id: 'connection-2',
        name: 'Render server',
        baseUrl: 'http://10.10.10.25:8188',
        enabled: false,
        lastOkAt: null,
        unreachableSince: null,
        lastError: null,
        recipes: [{ enabled: true, pausedAt: null, _count: { runs: 2 } }],
      },
    ] as never);
    mockGenerationRunFindMany
      .mockResolvedValueOnce([
        {
          id: 'run-1',
          status: 'submitted',
          createdAt: new Date('2026-09-04T07:55:00.000Z'),
          submittedAt: new Date('2026-09-04T07:56:00.000Z'),
          recipe: {
            id: 'recipe-1',
            name: 'Draft Fill',
            connection: { id: 'connection-1', name: 'Workstation' },
          },
        },
      ] as never)
      .mockResolvedValueOnce([
        {
          user: { username: 'furiousorca' },
          recipe: { connection: { baseUrl: 'http://10.10.10.24:8188' } },
        },
      ] as never);

    const body = await callOverview();

    expect(body.generation).toEqual({
      connections: [
        {
          id: 'connection-1',
          name: 'Workstation',
          baseUrl: 'http://10.10.10.24:8188',
          enabled: true,
          generatorCount: 2,
          enabledGeneratorCount: 1,
          activeRunCount: 1,
          runningRunCount: 1,
          runningOwnerUsername: 'furiousorca',
          pausedGeneratorCount: 1,
          lastOkAt: '2026-09-04T07:00:00.000Z',
          unreachableSince: '2026-09-04T07:01:00.000Z',
          lastError: 'No answer within 5 seconds',
        },
        {
          id: 'connection-2',
          name: 'Render server',
          baseUrl: 'http://10.10.10.25:8188',
          enabled: false,
          generatorCount: 1,
          enabledGeneratorCount: 1,
          activeRunCount: 2,
          runningRunCount: 0,
          runningOwnerUsername: null,
          pausedGeneratorCount: 0,
          lastOkAt: null,
          unreachableSince: null,
          lastError: null,
        },
      ],
      activeRuns: [
        {
          id: 'run-1',
          status: 'submitted',
          createdAt: '2026-09-04T07:55:00.000Z',
          submittedAt: '2026-09-04T07:56:00.000Z',
          generator: { id: 'recipe-1', name: 'Draft Fill' },
          connection: { id: 'connection-1', name: 'Workstation' },
        },
      ],
      connectionCount: 2,
      enabledConnectionCount: 1,
      generatorCount: 3,
      enabledGeneratorCount: 2,
      activeRunCount: 3,
      pooledRunningCount: 1,
    });
    expect(mockConnectionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: USER_ID },
        select: expect.objectContaining({
          recipes: expect.objectContaining({
            select: expect.objectContaining({
              _count: {
                select: { runs: { where: { status: { in: ['queued', 'submitted'] } } } },
              },
            }),
          }),
        }),
      })
    );
    expect(mockGenerationRunFindMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { userId: USER_ID, status: { in: ['queued', 'submitted'] } },
        take: 6,
      })
    );
    expect(mockGenerationRunFindMany).toHaveBeenNthCalledWith(2, {
      where: {
        status: 'submitted',
        recipe: {
          connection: {
            baseUrl: {
              in: ['http://10.10.10.24:8188', 'http://10.10.10.25:8188'],
            },
          },
        },
      },
      select: {
        user: { select: { username: true } },
        recipe: { select: { connection: { select: { baseUrl: true } } } },
      },
    });
  });

  it('scopes every dashboard query to the authenticated user', async () => {
    await callOverview();

    const calls = [
      ...mockDeviationGroupBy.mock.calls,
      ...mockDeviationCount.mock.calls,
      ...mockSaleQueueGroupBy.mock.calls,
      ...mockSaleQueueCount.mock.calls,
      ...mockSaleQueueFindFirst.mock.calls,
      ...mockAutomationGroupBy.mock.calls,
      ...mockConnectionFindMany.mock.calls,
      ...mockGenerationRunFindMany.mock.calls,
    ];
    expect(calls).not.toHaveLength(0);
    for (const [query] of calls) {
      expect(query).toEqual(
        expect.objectContaining({ where: expect.objectContaining({ userId: USER_ID }) })
      );
    }
  });
});
