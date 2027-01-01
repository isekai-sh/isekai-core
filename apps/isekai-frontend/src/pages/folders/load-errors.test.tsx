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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { FolderField } from '@/components/fields/FolderField';
import { anAccount } from '@/fixtures/rows';
import { useSessionStore } from '@/stores/session';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { render, screen } from '@/test-helpers/test-utils';
import { SavedPrices } from '../sales/SavedPrices';
import FolderPage from './FolderPage';
import FoldersPage from './FoldersPage';

const EMPTY = { galleries: [], results: [], presets: [], hasMore: false, nextOffset: 0 };
beforeEach(() => useSessionStore.setState({ account: anAccount() }));
afterEach(() => vi.unstubAllGlobals());

describe('folders and prices that cannot be loaded (H11)', () => {
  it('folders', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/', '/', <FoldersPage />);
    await expectReasonAndRetry(outage, 'Folders could not be loaded', /No folders yet/);
  });

  it('a folder is missing only when the folders are known', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/folders/1', '/folders/:id', <FolderPage />);
    expect(await screen.findByText('This folder could not be loaded')).toBeInTheDocument();
    outage.recover();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Folder not found')).toBeInTheDocument();
  });

  it('the picker for folders', async () => {
    const outage = startOutage(EMPTY);
    render(<FolderField value={[]} onChange={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose folders' }));
    await expectReasonAndRetry(outage, 'Folders could not be loaded', /You have no folders yet/);
  });

  it('saved prices', async () => {
    const outage = startOutage(EMPTY);
    render(<SavedPrices onClose={() => {}} />);
    await expectReasonAndRetry(outage, 'Prices could not be loaded', /No saved prices yet/);
  });
});
