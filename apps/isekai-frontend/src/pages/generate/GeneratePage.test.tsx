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
import userEvent from '@testing-library/user-event';
import type { ComfyConnection, GenerationRecipe } from '@/lib/api/generation';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import GeneratePage from './GeneratePage';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  listRecipes: vi.fn(),
  listRuns: vi.fn(),
  getRecipe: vi.fn(),
  updateRecipe: vi.fn(),
  resumeRecipe: vi.fn(),
}));

vi.mock('@/lib/api/generation', () => ({ generation: api }));

const date = '2027-01-01T00:00:00.000Z';
const connection: ComfyConnection = {
  id: 'connection-1',
  name: 'Workstation',
  baseUrl: 'http://gpu.test:8188',
  enabled: true,
  lastOkAt: date,
  unreachableSince: null,
  lastError: null,
  createdAt: date,
  updatedAt: date,
};
const recipe: GenerationRecipe = {
  id: 'recipe-1',
  name: 'Draft refill',
  description: null,
  connectionId: connection.id,
  enabled: true,
  workflowHash: 'hash',
  workflowVersion: 1,
  triggerMode: 'inventory',
  outputPolicy: 'direct_to_draft',
  lowWatermark: 5,
  targetStock: 10,
  scheduledQuantity: 1,
  scheduleTime: null,
  daysOfWeek: ['monday'],
  maxPerRun: 5,
  maxPerDay: 20,
  cooldownMinutes: 1,
  timeoutMinutes: 180,
  checkIntervalMinutes: 1,
  pausedAt: null,
  pauseReason: null,
  consecutiveFailures: 0,
  nextAttemptAt: null,
  lastTriggeredAt: null,
  createdAt: date,
  updatedAt: date,
  connection,
  runs: [],
  activeRunCount: 0,
};

function show(changes: Partial<GenerationRecipe>, server: Partial<ComfyConnection> = {}) {
  const shown = { ...connection, ...server };
  api.listConnections.mockResolvedValue({ connections: [shown] });
  api.listRecipes.mockResolvedValue({
    availableStock: 0,
    recipes: [{ ...recipe, connection: shown, ...changes }],
  });
  render(<GeneratePage />);
}

describe('Generation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');
    api.listRuns.mockResolvedValue({ runs: [], hasMore: false, nextCursor: null });
  });

  it('shows why a generator is paused and resumes it', async () => {
    api.resumeRecipe.mockResolvedValue({});
    show({ pausedAt: date, pauseReason: 'The last 3 runs failed. Last error: disk full' });

    expect(await screen.findByText(/Last error: disk full/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));

    expect(api.resumeRecipe).toHaveBeenCalledWith('recipe-1');
    await waitFor(() => expect(api.listRecipes).toHaveBeenCalledTimes(2));
  });

  it('says that ComfyUI is offline, and why', async () => {
    show({}, { unreachableSince: date, lastError: 'Connection refused (ECONNREFUSED)' });

    expect(await screen.findByText('Workstation is offline')).toBeInTheDocument();
    expect(screen.getByText(/No answer for/)).toBeInTheDocument();
    expect(screen.getByText('1 offline')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Connections' }));
    expect(screen.getByText(/Connection refused/)).toBeInTheDocument();
  });

  it('opens the editor with the saved workflow, which the list leaves out', async () => {
    api.getRecipe.mockResolvedValue({
      recipe: { ...recipe, workflow: { upload: { class_type: 'IsekaiUpload', inputs: {} } } },
    });
    show({});

    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const field = await screen.findByLabelText('Workflow JSON');
    expect((field as HTMLTextAreaElement).value).toContain('IsekaiUpload');
  });

  it('switches a generator off without sending a workflow', async () => {
    api.updateRecipe.mockResolvedValue({});
    show({});

    await userEvent.click(await screen.findByRole('switch'));
    const [id, input] = api.updateRecipe.mock.calls[0];
    expect(id).toBe('recipe-1');
    expect(input).toMatchObject({ enabled: false, name: 'Draft refill' });
    expect(input.workflow).toBeUndefined();
  });
});
