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

import { request } from '@/lib/request';

export type GenerationTriggerMode =
  | 'manual'
  | 'inventory'
  | 'scheduled_inventory'
  | 'scheduled_batch';
export type GenerationOutputPolicy = 'manual_review' | 'direct_to_draft';
export type GenerationRunStatus =
  | 'queued'
  | 'submitted'
  | 'completed'
  | 'failed'
  | 'timed_out'
  | 'cancelled';

export interface ComfyConnection {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  lastOkAt: string | null;
  /** Null while the server answers. */
  unreachableSince: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  _count?: { recipes: number };
}

export interface GenerationRun {
  id: string;
  recipeId: string;
  outputKey: string;
  status: GenerationRunStatus;
  trigger: 'manual' | 'inventory' | 'scheduled';
  workflowVersion: number;
  attempt: number;
  comfyPromptId: string | null;
  errorMessage: string | null;
  submittedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  recipe?: { name: string; connection?: { id: string; name: string } };
  deviation?: { id: string; title: string; status: string } | null;
}

export interface GenerationRunEvent {
  type: 'queued' | 'started' | 'cached' | 'completed' | 'failed' | 'interrupted';
  timestamp: string | null;
  message: string;
  nodeId?: string;
  nodeType?: string;
  nodeTitle?: string;
  exceptionType?: string;
  traceback?: string[];
}

export interface GenerationRunReport {
  runId: string;
  promptId: string | null;
  connectionName: string;
  coreStatus: GenerationRunStatus;
  state: 'not_submitted' | 'pending' | 'running' | 'completed' | 'failed' | 'not_found';
  queuePosition: number | null;
  fetchedAt: string;
  logs: {
    available: boolean;
    errorMessage: string | null;
    entries: Array<{ timestamp: string | null; message: string }>;
  };
  events: GenerationRunEvent[];
}

export interface ComfyConnectionReport {
  connectionId: string;
  connectionName: string;
  fetchedAt: string;
  queue: {
    available: boolean;
    errorMessage: string | null;
    running: number;
    pending: number;
  };
  logs: {
    available: boolean;
    errorMessage: string | null;
    entries: Array<{ timestamp: string | null; message: string }>;
  };
}

export interface GenerationRecipe {
  id: string;
  name: string;
  description: string | null;
  connectionId: string;
  enabled: boolean;
  workflowHash: string;
  workflowVersion: number;
  triggerMode: GenerationTriggerMode;
  outputPolicy: GenerationOutputPolicy;
  lowWatermark: number;
  targetStock: number;
  scheduledQuantity: number;
  scheduleTime: string | null;
  daysOfWeek: string[];
  maxPerRun: number;
  maxPerDay: number;
  cooldownMinutes: number;
  timeoutMinutes: number;
  checkIntervalMinutes: number;
  /** Only for an enabled generator with a schedule */
  nextRunAt?: string | null;
  pausedAt: string | null;
  pauseReason: string | null;
  consecutiveFailures: number;
  nextAttemptAt: string | null;
  lastTriggeredAt: string | null;
  createdAt: string;
  updatedAt: string;
  connection: ComfyConnection;
  runs: GenerationRun[];
  activeRunCount: number;
}

/** With the workflow, which lists leave out. */
export interface GenerationRecipeDetail extends Omit<GenerationRecipe, 'runs' | 'activeRunCount'> {
  workflow: Record<string, unknown>;
}

export interface GenerationRecipeInput {
  name: string;
  description?: string | null;
  connectionId: string;
  enabled: boolean;
  /** Leave out to keep the saved one. */
  workflow?: Record<string, unknown>;
  triggerMode: GenerationTriggerMode;
  outputPolicy: GenerationOutputPolicy;
  lowWatermark: number;
  targetStock: number;
  scheduledQuantity: number;
  scheduleTime?: string | null;
  daysOfWeek: string[];
  checkIntervalMinutes: number;
}

export const generation = {
  listConnections: () => request<{ connections: ComfyConnection[] }>('/generation/connections'),
  createConnection: (data: { name: string; baseUrl: string; enabled: boolean }) =>
    request<{ connection: ComfyConnection }>('/generation/connections', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateConnection: (id: string, data: { name: string; baseUrl: string; enabled: boolean }) =>
    request<{ connection: ComfyConnection }>(`/generation/connections/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteConnection: (id: string) =>
    request<void>(`/generation/connections/${id}`, { method: 'DELETE' }),
  testConnection: (id: string) =>
    request<{ ok: boolean; latencyMs: number; details: unknown }>(
      `/generation/connections/${id}/test`,
      { method: 'POST' }
    ),
  getConnectionReport: (id: string) =>
    request<{ report: ComfyConnectionReport }>(`/generation/connections/${id}/report`),
  listRecipes: () =>
    request<{ recipes: GenerationRecipe[]; availableStock: number }>('/generation/recipes'),
  getRecipe: (id: string) =>
    request<{ recipe: GenerationRecipeDetail }>(`/generation/recipes/${id}`),
  resumeRecipe: (id: string) =>
    request<{ recipe: GenerationRecipeDetail }>(`/generation/recipes/${id}/resume`, {
      method: 'POST',
    }),
  createRecipe: (data: GenerationRecipeInput) =>
    request<{ recipe: GenerationRecipe }>('/generation/recipes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateRecipe: (id: string, data: GenerationRecipeInput) =>
    request<{ recipe: GenerationRecipe }>(`/generation/recipes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteRecipe: (id: string) => request<void>(`/generation/recipes/${id}`, { method: 'DELETE' }),
  runRecipe: (id: string, quantity = 1) =>
    request<{ runs: GenerationRun[] }>(`/generation/recipes/${id}/run`, {
      method: 'POST',
      body: JSON.stringify({ quantity }),
    }),
  listRuns: (
    options: {
      limit?: number;
      cursor?: string;
      scope?: 'active' | 'history' | 'all';
    } = {}
  ) => {
    const params = new URLSearchParams();
    params.set('limit', String(options.limit ?? 30));
    if (options.cursor) params.set('cursor', options.cursor);
    if (options.scope) params.set('scope', options.scope);
    return request<{ runs: GenerationRun[]; hasMore: boolean; nextCursor: string | null }>(
      `/generation/runs?${params.toString()}`
    );
  },
  getRunReport: (id: string) =>
    request<{ report: GenerationRunReport }>(`/generation/runs/${id}/report`),
  retryRun: (id: string) =>
    request<{ run: GenerationRun }>(`/generation/runs/${id}/retry`, { method: 'POST' }),
};
