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

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import userEvent from '@testing-library/user-event';
import { Published } from './Published';
import { deviations, pricePresets, saleQueue } from '@/lib/api';
import type { Deviation } from '@isekai/shared';

vi.mock('@/lib/api', () => ({
  deviations: { list: vi.fn() },
  pricePresets: { list: vi.fn() },
  saleQueue: { list: vi.fn(), addToQueue: vi.fn() },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

describe('Published', () => {
  const createMockPublishedDeviation = (id: string, overrides?: Partial<Deviation>): Deviation =>
    ({
      id,
      title: `Published Deviation ${id}`,
      status: 'published',
      tags: [],
      description: '',
      galleryIds: [],
      files: [],
      publishedAt: new Date().toISOString(),
      deviationUrl: `https://deviantart.com/deviation/${id}`,
      ...overrides,
    }) as unknown as Deviation;

  const mockPreset = {
    id: 'preset1',
    name: 'Standard',
    price: 5000,
    currency: 'USD',
    isDefault: true,
  };

  const mockApi = (items: Deviation[], presets: object[] = [mockPreset]) => {
    vi.mocked(deviations.list).mockResolvedValue({
      deviations: items,
      total: items.length,
    } as any);
    vi.mocked(pricePresets.list).mockResolvedValue({ presets } as any);
    vi.mocked(saleQueue.list).mockResolvedValue({ items: [], total: 0 } as any);
  };

  // Renders the page and waits for the first page and the presets to load.
  const renderPublished = async (
    items = [createMockPublishedDeviation('1')],
    presets?: object[]
  ) => {
    mockApi(items, presets);
    const user = userEvent.setup();
    const { queryClient } = render(<Published />);
    await screen.findByText(items[0].title);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    return user;
  };

  // Checkbox 0 is "select all", checkbox 1 the first row.
  const openPresetDialog = async (presets?: object[]) => {
    const user = await renderPublished(undefined, presets);
    await user.click(screen.getAllByRole('checkbox')[1]);
    await user.click(screen.getByRole('button', { name: 'Set as Exclusive' }));
    await screen.findByText('Select Price Preset');
    return user;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should render loading state', () => {
    mockApi([]);
    vi.mocked(deviations.list).mockReturnValue(new Promise(() => {}));
    render(<Published />);

    expect(document.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('should render empty state when no published deviations', async () => {
    mockApi([]);
    render(<Published />);

    expect(await screen.findByText('No published deviations')).toBeInTheDocument();
  });

  it('should render published deviations list', async () => {
    await renderPublished(['1', '2', '3'].map((id) => createMockPublishedDeviation(id)));

    expect(screen.getByText('Published Deviation 2')).toBeInTheDocument();
    expect(screen.getByText('Published Deviation 3')).toBeInTheDocument();
    expect(screen.getByText('Showing 3 of 3 published')).toBeInTheDocument();
  });

  it('should handle individual selection', async () => {
    const user = await renderPublished();

    await user.click(screen.getAllByRole('checkbox')[1]);

    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('should handle select all toggle', async () => {
    const user = await renderPublished(['1', '2'].map((id) => createMockPublishedDeviation(id)));

    await user.click(screen.getAllByRole('checkbox')[0]);

    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('should show Set as Exclusive button when items selected', async () => {
    const user = await renderPublished();

    await user.click(screen.getAllByRole('checkbox')[1]);

    expect(screen.getByRole('button', { name: 'Set as Exclusive' })).toBeInTheDocument();
  });

  it('should pre-select the default preset when opening the dialog', async () => {
    await openPresetDialog();

    expect(screen.getByRole('combobox')).toHaveTextContent('Standard - $50.00 (Default)');
  });

  it('should show the range of a range preset', async () => {
    await openPresetDialog([{ ...mockPreset, price: 0, minPrice: 3000, maxPrice: 10000 }]);

    expect(screen.getByRole('combobox')).toHaveTextContent('Standard - $30.00 to $100.00');
  });

  it('should add the selection to the queue', async () => {
    vi.mocked(saleQueue.addToQueue).mockResolvedValue({ created: 1, skipped: 0 } as any);
    const user = await openPresetDialog();

    await user.click(screen.getByRole('button', { name: 'Add to Queue' }));

    await waitFor(() =>
      expect(saleQueue.addToQueue).toHaveBeenCalledWith({
        deviationIds: ['1'],
        pricePresetId: 'preset1',
      })
    );
  });

  it('should disable Add to Queue when no preset is selected', async () => {
    await openPresetDialog([{ ...mockPreset, isDefault: false }]);

    expect(screen.getByRole('button', { name: 'Add to Queue' })).toBeDisabled();
  });

  it('should show message when no presets available', async () => {
    await openPresetDialog([]);

    expect(screen.getByText('No price presets available')).toBeInTheDocument();
    expect(
      screen.getByText('Create a price preset first in the Price Presets page')
    ).toBeInTheDocument();
  });

  it('should display external links for deviations with URLs', async () => {
    await renderPublished();

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://deviantart.com/deviation/1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('should format published date correctly', async () => {
    const publishedDate = new Date('2025-01-15T10:00:00Z');
    await renderPublished([
      createMockPublishedDeviation('1', { publishedAt: publishedDate.toISOString() }),
    ]);

    const expected = publishedDate.toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    expect(screen.getByText(expected)).toBeInTheDocument();
  });
});
