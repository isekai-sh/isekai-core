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
import type { ReactElement } from 'react';
import { SavedMenu } from '@/components/fields/SavedMenu';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import GeneratePage from '../generate/GeneratePage';
import RequestsPage from '../requests/RequestsPage';
import { UploadKeys } from './connections/UploadKeys';
import PeoplePage from './PeoplePage';
import SavedPage from './SavedPage';
import ServerPage from './ServerPage';

const EMPTY = {
  ...{ templates: [], apiKeys: [], connections: [], recipes: [], runs: [], users: [] },
  ...{ accounts: [], items: [], next: null, hasMore: false },
};

/** Signed in, and then the server goes away */
function outage() {
  signInToFakeApi();
  return startOutage(EMPTY);
}
const at = (page: ReactElement) => renderAt('/', '/', page);

afterEach(() => vi.unstubAllGlobals());

describe('settings that cannot be loaded (H11, FL11)', () => {
  it.each([
    ['upload keys', <UploadKeys />, 'Upload keys could not be loaded', /No upload keys yet/],
    ['Generate', <GeneratePage />, 'Generate could not be loaded', /Let this server run ComfyUI/],
    ['requests', <RequestsPage />, 'Requests could not be loaded', /No agent has asked/],
  ])('%s', async (_, page, title, empty) => {
    const server = outage();
    at(page);
    await expectReasonAndRetry(server, title, empty);
  });

  it('saved tags and descriptions, each on its own', async () => {
    const server = outage();
    at(<SavedPage />);
    await waitFor(() => expect(screen.getAllByText(/could not be loaded/)).toHaveLength(2));
    expect(screen.queryByText(/No saved (tags|descriptions) yet/)).not.toBeInTheDocument();

    server.recover();
    for (const retry of screen.getAllByRole('button', { name: 'Retry' })) {
      await userEvent.click(retry);
    }
    expect(await screen.findByText('No saved tags yet.')).toBeInTheDocument();
    expect(await screen.findByText('No saved descriptions yet.')).toBeInTheDocument();
  });

  it('people', async () => {
    const server = outage();
    at(<PeoplePage />);
    expect(await screen.findByText('People could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('Nobody has signed in yet.')).not.toBeInTheDocument();

    server.recover();
    for (const retry of screen.getAllByRole('button', { name: 'Retry' })) {
      await userEvent.click(retry);
    }
    expect(await screen.findByText('Nobody has signed in yet.')).toBeInTheDocument();
  });

  it('invites are not shown as off when the server did not say', async () => {
    outage();
    at(<PeoplePage />);
    expect(await screen.findByText('This setting could not be loaded')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('the server page keeps what it knows', async () => {
    outage();
    at(<ServerPage />);
    expect(await screen.findByText('The numbers could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('The accounts could not be loaded')).toBeInTheDocument();
    expect(screen.getByText(/Asia\/Jakarta/)).toBeInTheDocument();
  });

  it.each([
    ['tag', 'Saved tags', /No saved tags yet/],
    ['description', 'Saved descriptions', /No saved descriptions yet/],
  ] as const)('the menu of saved %s', async (kind, label, empty) => {
    const server = outage();
    render(<SavedMenu kind={kind} onPick={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: label }));
    await expectReasonAndRetry(server, `${label} could not be loaded`, empty);
  });
});
