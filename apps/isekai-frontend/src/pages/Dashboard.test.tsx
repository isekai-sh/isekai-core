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
import type { DashboardOverviewResponse } from '@isekai/shared';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { Dashboard } from './Dashboard';

const api = vi.hoisted(() => ({ overview: vi.fn() }));

vi.mock('@/lib/api', () => ({ dashboard: { overview: api.overview } }));

vi.mock('@/components/ComfyServerLog', () => ({
  ComfyServerLog: ({ connectionName }: { connectionName: string }) => (
    <div>{connectionName} live log</div>
  ),
}));

vi.mock('date-fns', () => ({
  formatDistanceToNow: () => '2 hours ago',
}));

function makeOverview(): DashboardOverviewResponse {
  return {
    generatedAt: '2026-09-04T05:00:00.000Z',
    counts: {
      review: 3,
      uncurated: 7,
      curatedDrafts: 23,
      scheduled: 11,
      failed: 2,
      published24Hours: 5,
      published7Days: 29,
      salePending: 4,
      saleProcessing: 1,
      saleFailed: 2,
    },
    automations: { total: 5, enabled: 3 },
    generation: {
      connectionCount: 1,
      enabledConnectionCount: 1,
      generatorCount: 2,
      enabledGeneratorCount: 1,
      activeRunCount: 1,
      pooledRunningCount: 1,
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
          pausedGeneratorCount: 0,
          lastOkAt: '2026-09-04T04:59:00.000Z',
          unreachableSince: null,
          lastError: null,
        },
      ],
      activeRuns: [
        {
          id: 'run-1',
          status: 'submitted',
          createdAt: '2026-09-04T04:00:00.000Z',
          submittedAt: '2026-09-04T04:01:00.000Z',
          generator: { id: 'generator-1', name: 'Draft Fill' },
          connection: { id: 'connection-1', name: 'Workstation' },
        },
      ],
    },
    oldestPendingSaleAt: '2026-09-04T03:00:00.000Z',
  };
}

describe('Dashboard', () => {
  beforeEach(() => {
    api.overview.mockReset();
  });

  it('renders generation operations and one clickable automation summary', async () => {
    api.overview.mockResolvedValue(makeOverview());

    render(<Dashboard />);

    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByText('Active runs')).toBeInTheDocument();
    expect(screen.getByText('Workstation')).toBeInTheDocument();
    expect(screen.getByText(/Workstation · started/)).toBeInTheDocument();
    expect(screen.getByText('Draft Fill')).toBeInTheDocument();
    expect(screen.getByText('http://10.10.10.24:8188')).toBeInTheDocument();
    expect(screen.getByText(/owner @furiousorca/)).toBeInTheDocument();
    expect(screen.getByText('Failed').closest('a')).toHaveAttribute('href', '/failed');
    expect(screen.getByText('Failed').closest('a')).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: 'Automations: 3 enabled, 5 created' })).toHaveAttribute(
      'href',
      '/automation'
    );
    expect(screen.queryByText('Recent waiting items')).not.toBeInTheDocument();
    expect(screen.queryByText('Upcoming')).not.toBeInTheDocument();
  });

  it('says that ComfyUI is offline and that a generator is paused', async () => {
    const overview = makeOverview();
    Object.assign(overview.generation.connections[0], {
      unreachableSince: '2026-09-04T03:00:00.000Z',
      lastError: 'Connection refused (ECONNREFUSED)',
      pausedGeneratorCount: 1,
    });
    api.overview.mockResolvedValue(overview);

    render(<Dashboard />);

    expect(await screen.findByText('Offline')).toBeInTheDocument();
    expect(screen.getByText(/No answer for .*: Connection refused/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /1 generator paused/ })).toHaveAttribute(
      'href',
      '/generation'
    );
  });

  it('suggests connecting ComfyUI when no connections exist', async () => {
    const overview = makeOverview();
    overview.generation = {
      connections: [],
      activeRuns: [],
      connectionCount: 0,
      enabledConnectionCount: 0,
      generatorCount: 0,
      enabledGeneratorCount: 0,
      activeRunCount: 0,
      pooledRunningCount: 0,
    };
    api.overview.mockResolvedValue(overview);

    render(<Dashboard />);

    expect(await screen.findByText('Connect a ComfyUI server')).toBeInTheDocument();
    expect(screen.getByText('No ComfyUI connections')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Connect ComfyUI' })).toHaveLength(2);
  });

  it('suggests creating a generator when a connection has none', async () => {
    const overview = makeOverview();
    overview.generation.activeRuns = [];
    overview.generation.activeRunCount = 0;
    overview.generation.pooledRunningCount = 0;
    overview.generation.generatorCount = 0;
    overview.generation.enabledGeneratorCount = 0;
    overview.generation.connections[0].generatorCount = 0;
    overview.generation.connections[0].enabledGeneratorCount = 0;
    overview.generation.connections[0].activeRunCount = 0;
    overview.generation.connections[0].runningRunCount = 0;
    api.overview.mockResolvedValue(overview);

    render(<Dashboard />);

    expect(await screen.findByText('Create your first generator')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Create generator' })).toHaveLength(2);
  });

  it('offers a neutral retry state after an overview error', async () => {
    const user = userEvent.setup();
    api.overview.mockRejectedValueOnce(new Error('Overview unavailable'));
    api.overview.mockResolvedValueOnce(makeOverview());

    const { container } = render(<Dashboard />);

    expect(await screen.findByText('Dashboard could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('Overview unavailable')).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('destructive');

    await user.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getByText('Draft Fill')).toBeInTheDocument());
    expect(api.overview).toHaveBeenCalledTimes(2);
  });

  it('renders an accessible and symmetric loading skeleton', () => {
    api.overview.mockReturnValue(new Promise(() => undefined));

    render(<Dashboard />);

    expect(screen.getByRole('status', { name: 'Loading dashboard' })).toBeInTheDocument();
  });
});
