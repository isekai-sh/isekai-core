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

import { Router } from 'express';
import type { DeviationIngestSource, DeviationStatus, DraftCurationStatus } from '@isekai/shared';
import { prisma } from '../db/index.js';
import { curationScopeFilter } from '../lib/curation-status.js';

// Not mounted any more. Home replaces it, and W2 deletes this file.
interface DashboardCounts {
  review: number;
  uncurated: number;
  curatedDrafts: number;
  scheduled: number;
  failed: number;
  published24Hours: number;
  published7Days: number;
  salePending: number;
  saleProcessing: number;
  saleFailed: number;
}

interface DashboardFileVariantSummary {
  width: number;
  format: string;
  storageUrl: string;
}

interface DashboardFileSummary {
  storageUrl: string;
  variants: DashboardFileVariantSummary[];
}

interface DashboardDeviationSummary {
  id: string;
  title: string;
  status: DeviationStatus;
  ingestSource: DeviationIngestSource | null;
  curationStatus: DraftCurationStatus;
  curatedAt: string | null;
  scheduledAt: string | null;
  actualPublishAt: string | null;
  createdAt: string;
  files: DashboardFileSummary[];
}

interface DashboardAutomationScheduleRule {
  id: string;
  type: string;
  timeOfDay: string | null;
  intervalMinutes: number | null;
  deviationsPerInterval: number | null;
  dailyQuota: number | null;
  daysOfWeek: string[] | null;
  priority: number;
  enabled: boolean;
}

interface DashboardAutomationExecution {
  executedAt: string;
  scheduledCount: number;
  errorMessage: string | null;
}

interface DashboardAutomationSummary {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  enabled: boolean;
  isExecuting: boolean;
  scheduleRules: DashboardAutomationScheduleRule[];
  lastExecution: DashboardAutomationExecution | null;
}

interface DashboardComfyConnectionSummary {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  generatorCount: number;
  enabledGeneratorCount: number;
  activeRunCount: number;
  runningRunCount: number;
  runningOwnerUsername: string | null;
  pausedGeneratorCount: number;
  lastOkAt: string | null;
  /** Null while the server answers. */
  unreachableSince: string | null;
  lastError: string | null;
}

interface DashboardGenerationRunSummary {
  id: string;
  status: 'queued' | 'submitted';
  createdAt: string;
  submittedAt: string | null;
  generator: { id: string; name: string };
  connection: { id: string; name: string };
}

interface DashboardOverviewResponse {
  counts: DashboardCounts;
  automations: {
    total: number;
    enabled: number;
  };
  generation: {
    connections: DashboardComfyConnectionSummary[];
    activeRuns: DashboardGenerationRunSummary[];
    connectionCount: number;
    enabledConnectionCount: number;
    generatorCount: number;
    enabledGeneratorCount: number;
    activeRunCount: number;
    pooledRunningCount: number;
  };
  oldestPendingSaleAt: string | null;
  generatedAt: string;
}

const router = Router();
const DAY_MS = 24 * 60 * 60 * 1000;
const DASHBOARD_ACTIVE_RUN_LIMIT = 6;
/** What the Scheduled page lists: also posts that are going out right now. */
const SCHEDULED_PAGE_STATUSES = ['scheduled', 'uploading', 'publishing'] as const;
const ACTIVE_RUN_STATUSES = ['queued', 'submitted'] as const;

// GET /api/dashboard/overview - bounded operational summary for the authenticated user
router.get('/overview', async (req, res) => {
  const userId = req.user!.id;
  const now = new Date();
  const last24Hours = new Date(now.getTime() - DAY_MS);
  const last7Days = new Date(now.getTime() - 7 * DAY_MS);

  const [
    deviationStatusCounts,
    uncurated,
    curatedDrafts,
    published24Hours,
    published7Days,
    saleStatusCounts,
    saleFailed24Hours,
    automationStatusCounts,
    connections,
    activeRuns,
    oldestPendingSale,
  ] = await Promise.all([
    prisma.deviation.groupBy({
      by: ['status'],
      where: { userId, status: { in: ['review', ...SCHEDULED_PAGE_STATUSES, 'failed'] } },
      _count: { _all: true },
    }),
    prisma.deviation.count({
      where: { userId, status: 'draft', ...curationScopeFilter('uncurated') },
    }),
    prisma.deviation.count({
      where: { userId, status: 'draft', ...curationScopeFilter('curated') },
    }),
    prisma.deviation.count({
      where: { userId, status: 'published', publishedAt: { gte: last24Hours, lte: now } },
    }),
    prisma.deviation.count({
      where: { userId, status: 'published', publishedAt: { gte: last7Days, lte: now } },
    }),
    prisma.saleQueue.groupBy({
      by: ['status'],
      where: { userId, status: { in: ['pending', 'processing'] } },
      _count: { _all: true },
    }),
    prisma.saleQueue.count({
      where: {
        userId,
        status: 'failed',
        updatedAt: { gte: last24Hours, lte: now },
      },
    }),
    prisma.automation.groupBy({
      by: ['enabled'],
      where: { userId },
      _count: { _all: true },
    }),
    prisma.comfyConnection.findMany({
      where: { userId },
      orderBy: [{ enabled: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        baseUrl: true,
        enabled: true,
        lastOkAt: true,
        unreachableSince: true,
        lastError: true,
        recipes: {
          select: {
            enabled: true,
            pausedAt: true,
            _count: {
              select: {
                runs: { where: { status: { in: [...ACTIVE_RUN_STATUSES] } } },
              },
            },
          },
        },
      },
    }),
    prisma.generationRun.findMany({
      where: { userId, status: { in: [...ACTIVE_RUN_STATUSES] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: DASHBOARD_ACTIVE_RUN_LIMIT,
      select: {
        id: true,
        status: true,
        createdAt: true,
        submittedAt: true,
        recipe: {
          select: {
            id: true,
            name: true,
            connection: { select: { id: true, name: true } },
          },
        },
      },
    }),
    prisma.saleQueue.findFirst({
      where: { userId, status: 'pending' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { createdAt: true },
    }),
  ]);

  const ownedBaseUrls = [...new Set(connections.map((connection) => connection.baseUrl))];
  const pooledSubmittedRuns =
    ownedBaseUrls.length === 0
      ? []
      : await prisma.generationRun.findMany({
          where: {
            status: 'submitted',
            recipe: { connection: { baseUrl: { in: ownedBaseUrls } } },
          },
          select: {
            user: { select: { username: true } },
            recipe: { select: { connection: { select: { baseUrl: true } } } },
          },
        });
  const runningByBaseUrl = new Map<string, number>();
  const runningOwnerByBaseUrl = new Map<string, string>();
  for (const run of pooledSubmittedRuns) {
    const baseUrl = run.recipe.connection.baseUrl;
    runningByBaseUrl.set(baseUrl, (runningByBaseUrl.get(baseUrl) ?? 0) + 1);
    if (!runningOwnerByBaseUrl.has(baseUrl)) {
      runningOwnerByBaseUrl.set(baseUrl, run.user.username);
    }
  }

  const countDeviationStatus = (...statuses: DeviationStatus[]) =>
    deviationStatusCounts
      .filter((entry) => statuses.includes(entry.status))
      .reduce((total, entry) => total + entry._count._all, 0);
  const countSaleStatus = (status: 'pending' | 'processing') =>
    saleStatusCounts.find((entry) => entry.status === status)?._count._all ?? 0;
  const countAutomationStatus = (enabled: boolean) =>
    automationStatusCounts.find((entry) => entry.enabled === enabled)?._count._all ?? 0;

  const connectionSummaries = connections.map((connection) => ({
    id: connection.id,
    name: connection.name,
    baseUrl: connection.baseUrl,
    enabled: connection.enabled,
    generatorCount: connection.recipes.length,
    enabledGeneratorCount: connection.recipes.filter((recipe) => recipe.enabled).length,
    activeRunCount: connection.recipes.reduce((total, recipe) => total + recipe._count.runs, 0),
    runningRunCount: runningByBaseUrl.get(connection.baseUrl) ?? 0,
    runningOwnerUsername: runningOwnerByBaseUrl.get(connection.baseUrl) ?? null,
    pausedGeneratorCount: connection.recipes.filter((recipe) => recipe.pausedAt).length,
    lastOkAt: connection.lastOkAt?.toISOString() ?? null,
    unreachableSince: connection.unreachableSince?.toISOString() ?? null,
    lastError: connection.lastError,
  }));

  const response: DashboardOverviewResponse = {
    counts: {
      review: countDeviationStatus('review'),
      uncurated,
      curatedDrafts,
      scheduled: countDeviationStatus(...SCHEDULED_PAGE_STATUSES),
      failed: countDeviationStatus('failed'),
      published24Hours,
      published7Days,
      salePending: countSaleStatus('pending'),
      saleProcessing: countSaleStatus('processing'),
      saleFailed: saleFailed24Hours,
    },
    automations: {
      total: countAutomationStatus(true) + countAutomationStatus(false),
      enabled: countAutomationStatus(true),
    },
    generation: {
      connections: connectionSummaries,
      activeRuns: activeRuns.map((run) => ({
        id: run.id,
        status: run.status as 'queued' | 'submitted',
        createdAt: run.createdAt.toISOString(),
        submittedAt: run.submittedAt?.toISOString() ?? null,
        generator: { id: run.recipe.id, name: run.recipe.name },
        connection: run.recipe.connection,
      })),
      connectionCount: connectionSummaries.length,
      enabledConnectionCount: connectionSummaries.filter((connection) => connection.enabled).length,
      generatorCount: connectionSummaries.reduce(
        (total, connection) => total + connection.generatorCount,
        0
      ),
      enabledGeneratorCount: connectionSummaries.reduce(
        (total, connection) => total + connection.enabledGeneratorCount,
        0
      ),
      activeRunCount: connectionSummaries.reduce(
        (total, connection) => total + connection.activeRunCount,
        0
      ),
      pooledRunningCount: [...runningByBaseUrl.values()].reduce((total, count) => total + count, 0),
    },
    oldestPendingSaleAt: oldestPendingSale?.createdAt.toISOString() ?? null,
    generatedAt: now.toISOString(),
  };

  res.set('Cache-Control', 'private, no-store');
  res.json(response);
});

export { router as dashboardRouter };
