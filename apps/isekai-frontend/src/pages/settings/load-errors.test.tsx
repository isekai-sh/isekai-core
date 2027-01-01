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

import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { DescriptionTemplateSelector, TagTemplateSelector } from '@/components/TemplateSelector';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import GeneratePage from '../generate/GeneratePage';
import ConnectionsPage from './ConnectionsPage';
import SavedPage from './SavedPage';
import { ServerSettings } from './ServerSettings';

const EMPTY = {
  ...{ templates: [], apiKeys: [], connections: [], recipes: [], runs: [], users: [] },
  ...{ accounts: [], hasMore: false },
};
afterEach(() => vi.unstubAllGlobals());

describe('settings that cannot be loaded (H11, FL11)', () => {
  it('upload keys', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/', '/', <ConnectionsPage />);
    await expectReasonAndRetry(outage, 'API keys could not be loaded', /No API keys yet/);
  });

  it('Generate', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/', '/', <GeneratePage />);
    await expectReasonAndRetry(outage, 'Generation could not be loaded', /Connect ComfyUI first/);
  });

  it('people', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/', '/', <ServerSettings tab="team" />);
    await expectReasonAndRetry(outage, 'Team members could not be loaded', /No team members found/);
  });

  it('saved tags and descriptions, each on its own', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/', '/', <SavedPage />);
    await waitFor(() =>
      expect(screen.getAllByText('Templates could not be loaded')).toHaveLength(2)
    );
    expect(screen.queryByText(/No (tag|description) templates/)).not.toBeInTheDocument();

    outage.recover();
    for (const retry of screen.getAllByRole('button', { name: 'Retry' })) {
      await userEvent.click(retry);
    }
    expect(await screen.findByText(/No tag templates/)).toBeInTheDocument();
    expect(await screen.findByText(/No description templates/)).toBeInTheDocument();
  });

  it('the server does not show invites as off when it does not know', async () => {
    startOutage(EMPTY);
    renderAt('/', '/', <ServerSettings tab="instance" />);
    expect(await screen.findByText('This setting could not be loaded')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.getByText('Account health could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('Instance information could not be loaded')).toBeInTheDocument();
  });

  it.each([
    ['tags', <TagTemplateSelector onSelect={() => {}} />],
    ['descriptions', <DescriptionTemplateSelector onSelect={() => {}} />],
  ])('the picker for saved %s', async (_, picker) => {
    const outage = startOutage(EMPTY);
    render(picker);
    await userEvent.click(screen.getByRole('button', { name: /Templates/ }));
    await expectReasonAndRetry(outage, 'Templates could not be loaded', /No templates yet/);
  });
});
