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
import { Scheduled } from './Scheduled';
import { useNavigate } from 'react-router-dom';
import { deviations } from '@/lib/api';
import type { Deviation } from '@isekai/shared';

vi.mock('@/lib/api', () => ({
  deviations: {
    list: vi.fn(),
    update: vi.fn(),
    batchReschedule: vi.fn(),
    batchCancel: vi.fn(),
    batchPublishNow: vi.fn(),
  },
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: vi.fn(),
  };
});

vi.mock('@/hooks/use-toast', () => ({
  toast: vi.fn(),
}));

vi.mock('@/components/ui/date-time-picker', () => ({
  DateTimePicker: ({ setDate }: { setDate: (date: Date) => void }) => (
    <button onClick={() => setDate(new Date('2030-01-01T10:00:00Z'))}>Pick date</button>
  ),
}));

vi.mock('@/components/GallerySelector', () => ({
  GallerySelector: ({ onSelect, triggerButton }: any) => (
    <div>
      {triggerButton}
      <button onClick={() => onSelect(['gallery1'])}>Select Gallery</button>
    </div>
  ),
}));

vi.mock('@/components/TemplateSelector', () => ({
  TagTemplateSelector: () => null,
  DescriptionTemplateSelector: () => null,
}));

describe('Scheduled', () => {
  const mockNavigate = vi.fn();
  const HOUR = 3600000;

  const createMockScheduledDeviation = (id: string, overrides?: Partial<Deviation>): Deviation =>
    ({
      id,
      title: `Scheduled ${id}`,
      status: 'scheduled',
      tags: ['tag1', 'tag2'],
      description: 'Test description',
      galleryIds: [],
      files: [
        {
          id: `file-${id}`,
          storageUrl: `https://example.com/file-${id}.jpg`,
          mimeType: 'image/jpeg',
        },
      ],
      scheduledAt: new Date(Date.now() + HOUR).toISOString(),
      ...overrides,
    }) as unknown as Deviation;

  const listReturns = (items: Deviation[]) =>
    vi.mocked(deviations.list).mockResolvedValue({
      deviations: items,
      total: items.length,
    } as any);

  // Renders the page and waits for the first page to load.
  const renderScheduled = async (items = [createMockScheduledDeviation('1')]) => {
    listReturns(items);
    const user = userEvent.setup();
    render(<Scheduled />);
    await screen.findByText(items[0].title);
    return user;
  };

  // Checkbox 0 is "select all", checkbox 1 the first row.
  const renderWithSelection = async () => {
    const user = await renderScheduled();
    await user.click(screen.getAllByRole('checkbox')[1]);
    return user;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useNavigate).mockReturnValue(mockNavigate);
  });

  it('should render loading state', () => {
    vi.mocked(deviations.list).mockReturnValue(new Promise(() => {}));
    render(<Scheduled />);

    expect(document.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('should render empty state when no scheduled deviations', async () => {
    listReturns([]);
    render(<Scheduled />);

    expect(await screen.findByText('No scheduled deviations')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to Drafts' })).toBeInTheDocument();
  });

  it('should render scheduled deviations with count', async () => {
    await renderScheduled(['1', '2', '3'].map((id) => createMockScheduledDeviation(id)));

    expect(screen.getByText('Showing 3 of 3 scheduled')).toBeInTheDocument();
    expect(screen.getByText('Scheduled 2')).toBeInTheDocument();
    expect(screen.getByText('Scheduled 3')).toBeInTheDocument();
  });

  it('should handle select all functionality', async () => {
    const user = await renderScheduled(['1', '2'].map((id) => createMockScheduledDeviation(id)));

    await user.click(screen.getAllByRole('checkbox')[0]);

    for (const checkbox of screen.getAllByRole('checkbox')) {
      expect(checkbox).toBeChecked();
    }
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('should show bulk operations when items selected', async () => {
    await renderWithSelection();

    expect(screen.getByRole('button', { name: 'Cancel Selected' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish Now' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pick date' })).toBeInTheDocument();
  });

  it('should show publish now confirmation dialog', async () => {
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Publish Now' }));

    expect(await screen.findByText('Publish 1 deviation now?')).toBeInTheDocument();
  });

  it('should display scheduled time for each deviation', async () => {
    const scheduledAt = new Date(Date.now() + HOUR);
    await renderScheduled([
      createMockScheduledDeviation('1', { scheduledAt: scheduledAt.toISOString() }),
    ]);

    const expected = scheduledAt.toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it.each([
    ['time remaining', 2.5 * HOUR, 'in 2h'],
    ['queued within the last hour', -HOUR / 2, 'Queued'],
    ['past due after an hour', -2 * HOUR, 'Past Due'],
  ])('should show status badge: %s', async (_name, offset, badge) => {
    await renderScheduled([
      createMockScheduledDeviation('1', {
        scheduledAt: new Date(Date.now() + offset).toISOString(),
      }),
    ]);

    expect(screen.getByText(badge)).toBeInTheDocument();
  });

  it('shows a post while it is being published, without offering actions for it', async () => {
    const user = await renderScheduled([
      createMockScheduledDeviation('1'),
      createMockScheduledDeviation('2', { status: 'publishing' as Deviation['status'] }),
    ]);

    expect(screen.getByText('Publishing')).toBeInTheDocument();
    expect(deviations.list).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'scheduled,uploading,publishing' })
    );
    await user.click(screen.getAllByRole('checkbox')[0]);
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')[2]).toBeDisabled();
  });

  it('should navigate to drafts', async () => {
    listReturns([]);
    const user = userEvent.setup();
    render(<Scheduled />);

    await user.click(screen.getByRole('button', { name: 'Go to Drafts' }));

    expect(mockNavigate).toHaveBeenCalledWith('/draft');
  });

  it('should summarise tags for scheduled deviations', async () => {
    await renderScheduled([
      createMockScheduledDeviation('1', { tags: ['fantasy', 'art', 'digital', 'extra'] }),
    ]);

    expect(screen.getByText('4 tags')).toBeInTheDocument();
  });

  it('should open bulk tag editor', async () => {
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Tags' }));

    expect(await screen.findByPlaceholderText('Add tag and press Enter...')).toBeInTheDocument();
  });

  it('should open bulk description editor', async () => {
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Description' }));

    expect(await screen.findByPlaceholderText('Enter description...')).toBeInTheDocument();
  });

  it('should clear selection', async () => {
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Clear selection' }));

    expect(screen.getAllByRole('checkbox')[1]).not.toBeChecked();
  });

  it('should display file preview when available', async () => {
    await renderScheduled();

    const images = screen.getAllByRole('img');
    expect(images.some((img) => img.getAttribute('src')?.includes('file-1.jpg'))).toBe(true);
  });

  // Known fault C1: the optimistic updates read the paged cache as a flat list,
  // throw in onMutate, and the request is never sent.
  describe('bulk actions (C1)', () => {
    it.fails('C1: should reschedule the selection', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Pick date' }));

      await waitFor(() =>
        expect(deviations.batchReschedule).toHaveBeenCalledWith(['1'], '2030-01-01T10:00:00.000Z')
      );
    });

    it.fails('C1: should cancel the selection', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Cancel Selected' }));
      await user.click(await screen.findByRole('button', { name: 'Move to Drafts' }));

      await waitFor(() => expect(deviations.batchCancel).toHaveBeenCalledWith(['1']));
    });

    it.fails('C1: should publish the selection now', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Publish Now' }));
      await screen.findByText('Publish 1 deviation now?');
      await user.click(screen.getByRole('button', { name: 'Publish Now' }));

      await waitFor(() => expect(deviations.batchPublishNow).toHaveBeenCalledWith(['1']));
    });

    it.fails('C1: should assign folders', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Select Gallery' }));

      await waitFor(() =>
        expect(deviations.update).toHaveBeenCalledWith('1', { galleryIds: ['gallery1'] })
      );
    });

    it.fails('C1: should assign tags', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Tags' }));
      await user.type(
        await screen.findByPlaceholderText('Add tag and press Enter...'),
        'tag3{Enter}'
      );
      await user.click(screen.getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(deviations.update).toHaveBeenCalledWith('1', { tags: ['tag3'] }));
    });

    it.fails('C1: should assign a description', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Description' }));
      await user.type(await screen.findByPlaceholderText('Enter description...'), 'Hello');
      await user.click(screen.getByRole('button', { name: 'Apply' }));

      await waitFor(() =>
        expect(deviations.update).toHaveBeenCalledWith('1', { description: 'Hello' })
      );
    });
  });
});
