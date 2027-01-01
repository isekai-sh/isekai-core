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
import { GallerySelector } from '@/components/GallerySelector';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { render, screen } from '@/test-helpers/test-utils';
import { SavedPrices } from '../sales/SavedPrices';
import FolderPage from './FolderPage';
import FoldersPage from './FoldersPage';

const EMPTY = { galleries: [], results: [], presets: [], hasMore: false, nextOffset: 0 };
afterEach(() => vi.unstubAllGlobals());

describe('folders and prices that cannot be loaded (H11)', () => {
  it('folders', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/', '/', <FoldersPage />);
    await expectReasonAndRetry(outage, 'Galleries could not be loaded', /No galleries yet/);
  });

  it('a folder is missing only when the folders are known', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/folders/1', '/folders/:id', <FolderPage />);
    expect(await screen.findByText('This gallery could not be loaded')).toBeInTheDocument();
    outage.recover();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Gallery not found')).toBeInTheDocument();
  });

  it('the picker for folders', async () => {
    const outage = startOutage(EMPTY);
    render(<GallerySelector selectedGalleryIds={[]} onSelect={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Select Folders/ }));
    await expectReasonAndRetry(
      outage,
      'Folders could not be loaded',
      /No gallery folders available/
    );
  });

  it('saved prices', async () => {
    const outage = startOutage(EMPTY);
    renderAt('/', '/', <SavedPrices />);
    await expectReasonAndRetry(outage, 'Price presets could not be loaded', /No price presets/);
  });
});
