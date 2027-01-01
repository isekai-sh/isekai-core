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
import type { ComfyConnection, GenerationRecipe, GenerationRun } from '@/lib/api/generation';
import { render, screen, waitFor, within } from '@/test-helpers/test-utils';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import GeneratePage from './GeneratePage';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  listRecipes: vi.fn(),
  listRuns: vi.fn(),
  getRecipe: vi.fn(),
  updateRecipe: vi.fn(),
  resumeRecipe: vi.fn(),
  createRecipe: vi.fn(),
  deleteRecipe: vi.fn(),
  getRunReport: vi.fn(),
  getConnectionReport: vi.fn(),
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
  return render(<GeneratePage />);
}

const run = (id: string, status: GenerationRun['status']): GenerationRun => ({
  id,
  recipeId: recipe.id,
  outputKey: 'output',
  status,
  trigger: 'manual',
  workflowVersion: 1,
  attempt: 1,
  comfyPromptId: id,
  errorMessage: null,
  submittedAt: date,
  completedAt: status === 'completed' ? date : null,
  createdAt: date,
  recipe: { name: `Run ${id}`, connection },
});

/** What the server lists as running, and as finished */
function runs(active: GenerationRun[], history: GenerationRun[]) {
  api.listRuns.mockImplementation(async ({ scope }: { scope: string }) => ({
    runs: scope === 'active' ? active : history,
    hasMore: false,
    nextCursor: null,
  }));
}

describe('Generate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signInToFakeApi();
    runs([], []);
  });

  it('shows why a generator is paused and resumes it', async () => {
    api.resumeRecipe.mockResolvedValue({});
    show({ pausedAt: date, pauseReason: 'The last 3 runs failed. Last error: disk full' });

    expect(await screen.findByText(/Last error: disk full/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resume Draft refill' }));

    expect(api.resumeRecipe).toHaveBeenCalledWith('recipe-1');
    await waitFor(() => expect(api.listRecipes).toHaveBeenCalledTimes(2));
  });

  it('says that ComfyUI is offline, and why', async () => {
    show({}, { unreachableSince: date, lastError: 'Connection refused (ECONNREFUSED)' });

    expect(await screen.findByText('Workstation is offline')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Problems' })).toHaveTextContent('Connection refused');
  });

  it('reports no problem of a generator that is off, nor of its server', async () => {
    show(
      { enabled: false, pausedAt: date, pauseReason: 'The last 3 runs failed' },
      { unreachableSince: date, lastError: 'Connection refused (ECONNREFUSED)' }
    );

    expect(await screen.findByText('Draft refill')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Problems' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Paused/)).not.toBeInTheDocument();
  });

  it('opens the editor with the saved workflow, which the list leaves out', async () => {
    api.getRecipe.mockResolvedValue({
      recipe: { ...recipe, workflow: { upload: { class_type: 'IsekaiUpload', inputs: {} } } },
    });
    show({});

    await userEvent.click(await screen.findByRole('button', { name: 'More for Draft refill' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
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

  it('moves a run that ended into the history by itself (M24)', async () => {
    runs([run('a', 'submitted')], []);
    const { queryClient } = show({});
    expect(await screen.findByRole('list', { name: 'Running now' })).toHaveTextContent('Run a');

    runs([], [run('a', 'completed')]);
    // The poll of the running ones only
    await queryClient.refetchQueries({ queryKey: ['generation', 'runs', 'active'] });

    expect(await screen.findByRole('list', { name: 'History' })).toHaveTextContent('Run a');
    expect(screen.queryByRole('list', { name: 'Running now' })).not.toBeInTheDocument();
  });

  it('creates a new one after a delete, instead of changing the deleted one (FL8)', async () => {
    api.getRecipe.mockResolvedValue({ recipe: { ...recipe, workflow: {} } });
    api.deleteRecipe.mockResolvedValue(undefined);
    api.createRecipe.mockResolvedValue({});
    show({});
    const menu = async (item: string) => {
      await userEvent.click(await screen.findByRole('button', { name: 'More for Draft refill' }));
      await userEvent.click(screen.getByRole('menuitem', { name: item }));
    };

    await menu('Edit');
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await menu('Delete');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteRecipe).toHaveBeenCalledWith('recipe-1'));

    await userEvent.click(await screen.findByRole('button', { name: 'New generator' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByLabelText('Name')).toHaveValue('');
    await userEvent.type(dialog.getByLabelText('Name'), 'Fresh');
    await userEvent.type(dialog.getByLabelText('Workflow JSON'), '{{}');
    await userEvent.click(dialog.getByRole('button', { name: 'Save generator' }));

    await waitFor(() => expect(api.createRecipe).toHaveBeenCalled());
    expect(api.updateRecipe).not.toHaveBeenCalled();
  });

  it('never shows the report of the previous run (FL9)', async () => {
    runs([], [run('a', 'completed'), run('b', 'completed')]);
    api.getRunReport.mockImplementation(async (id: string) => {
      if (id === 'b') return new Promise(() => {});
      return {
        report: {
          runId: id,
          promptId: 'prompt-of-a',
          state: 'completed',
          queuePosition: null,
          connectionName: 'Workstation',
          events: [],
          logs: { available: true, entries: [] },
        },
      };
    });
    show({});
    const details = await screen.findAllByRole('button', { name: 'Details' });

    await userEvent.click(details[0]);
    expect(await screen.findByText(/prompt-of-a/)).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(details[1]);

    expect(screen.queryByText(/prompt-of-a/)).not.toBeInTheDocument();
    expect(screen.getByText(/Reading ComfyUI/)).toBeInTheDocument();
  });
});
