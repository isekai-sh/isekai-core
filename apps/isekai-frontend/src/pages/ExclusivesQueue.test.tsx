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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, within } from '@/test-helpers/test-utils';
import userEvent from '@testing-library/user-event';
import { ExclusivesQueue } from './ExclusivesQueue';
import { saleQueue, type SaleQueueItem } from '@/lib/api';

vi.mock('@/lib/api', () => ({
  saleQueue: { list: vi.fn(), remove: vi.fn() },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('date-fns', () => ({
  formatDistanceToNow: () => '2 hours ago',
}));

describe('ExclusivesQueue', () => {
  const createMockQueueItem = (
    id: string,
    status: 'pending' | 'processing' | 'completed' | 'failed' = 'pending',
    overrides?: Partial<SaleQueueItem>
  ): SaleQueueItem =>
    ({
      id,
      status,
      attempts: 0,
      lastAttemptAt: null,
      errorMessage: null,
      deviation: {
        title: `Queue Item ${id}`,
        deviationUrl: `https://deviantart.com/deviation/${id}`,
      },
      price: 5000,
      pricePreset: { name: 'Standard', price: 5000, currency: 'USD' },
      ...overrides,
    }) as unknown as SaleQueueItem;

  const listReturns = (items: SaleQueueItem[]) =>
    vi.mocked(saleQueue.list).mockResolvedValue({ items, total: items.length } as any);

  const renderQueue = async (items: SaleQueueItem[]) => {
    listReturns(items);
    const user = userEvent.setup();
    render(<ExclusivesQueue />);
    await screen.findByText(items[0].deviation.title!);
    return user;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should render loading state for queue', () => {
    vi.mocked(saleQueue.list).mockReturnValue(new Promise(() => {}));
    render(<ExclusivesQueue />);

    expect(document.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('should show empty state for queue', async () => {
    listReturns([]);
    render(<ExclusivesQueue />);

    expect(await screen.findByText('No items in queue')).toBeInTheDocument();
  });

  it("should show the item's own price, not the preset's", async () => {
    await renderQueue([
      createMockQueueItem('1', 'pending', {
        price: 4200,
        pricePreset: { name: 'Random', price: 0, currency: 'USD' },
      } as Partial<SaleQueueItem>),
    ]);

    expect(screen.getByText('$42.00')).toBeInTheDocument();
  });

  it('should render queue items with status badges', async () => {
    await renderQueue([
      createMockQueueItem('1', 'pending'),
      createMockQueueItem('2', 'processing'),
      createMockQueueItem('3', 'completed'),
      createMockQueueItem('4', 'failed'),
    ]);

    const table = within(screen.getByRole('table'));
    for (const label of ['Pending', 'Processing', 'Completed', 'Failed']) {
      expect(table.getByText(label)).toBeInTheDocument();
    }
  });

  it('should display status summary counts', async () => {
    await renderQueue([
      createMockQueueItem('1', 'pending'),
      createMockQueueItem('2', 'pending'),
      createMockQueueItem('3', 'completed'),
    ]);

    expect(screen.getByRole('button', { name: /2\s*Pending/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /1\s*Completed/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /0\s*Failed/ })).toBeInTheDocument();
  });

  it('should filter queue by status', async () => {
    const user = await renderQueue([createMockQueueItem('1', 'pending')]);

    await user.click(screen.getByRole('button', { name: /Pending/ }));

    expect(saleQueue.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'pending' }));
  });

  it('should confirm before removing a queue item', async () => {
    vi.mocked(saleQueue.remove).mockResolvedValue({} as any);
    const user = await renderQueue([createMockQueueItem('1', 'pending')]);

    const row = screen.getByRole('row', { name: /Queue Item 1/ });
    await user.click(within(row).getByRole('button'));
    expect(await screen.findByText('Remove from Queue?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove' }));

    expect(saleQueue.remove).toHaveBeenCalledWith('1');
  });

  it('should display error message for failed items', async () => {
    await renderQueue([
      createMockQueueItem('1', 'failed', { errorMessage: 'Failed to set exclusive sale' }),
    ]);

    expect(screen.getByText('Failed to set exclusive sale')).toBeInTheDocument();
  });

  it('should display attempt count for failed items', async () => {
    await renderQueue([
      createMockQueueItem('1', 'failed', {
        attempts: 3,
        lastAttemptAt: new Date().toISOString(),
      }),
    ]);

    expect(screen.getByText('2 hours ago (3/3)')).toBeInTheDocument();
  });

  it('should poll queue data every 10 seconds', async () => {
    vi.useFakeTimers();
    listReturns([]);
    render(<ExclusivesQueue />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(saleQueue.list).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(10000));

    expect(saleQueue.list).toHaveBeenCalledTimes(2);
  });
});
