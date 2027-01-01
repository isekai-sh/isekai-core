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
import { Draft } from './Draft';
import { deviations } from '@/lib/api';
import { toast } from '@/hooks/use-toast';
import type { Deviation } from '@isekai/shared';

vi.mock('@/lib/api', () => ({
  deviations: {
    list: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    batchDelete: vi.fn(),
    batchSchedule: vi.fn(),
  },
  curation: { markSelected: vi.fn(), markAllMatching: vi.fn() },
}));

vi.mock('@/components/UploadModeDialog', () => ({
  UploadModeDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="upload-mode-dialog" /> : null,
}));

vi.mock('@/components/UploadDialog', () => ({
  UploadDialog: () => null,
}));

vi.mock('@/components/DraftTableRow', () => ({
  DraftTableRow: ({ draft, onSelect, isSelected }: any) => (
    <tr data-testid={`draft-row-${draft.id}`}>
      <td>
        <input
          type="checkbox"
          checked={isSelected}
          onChange={onSelect}
          data-testid={`checkbox-${draft.id}`}
        />
      </td>
      <td>{draft.title}</td>
    </tr>
  ),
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

vi.mock('@/hooks/use-toast', () => ({
  toast: vi.fn(),
}));

describe('Draft', () => {
  const createMockDraft = (id: string): Deviation =>
    ({
      id,
      title: `Draft ${id}`,
      status: 'draft',
      tags: [],
      description: '',
      galleryIds: [],
      files: [],
      scheduledAt: null,
    }) as unknown as Deviation;

  const listReturns = (...ids: string[]) =>
    vi.mocked(deviations.list).mockResolvedValue({
      deviations: ids.map(createMockDraft),
      total: ids.length,
    } as any);

  // Renders the page and waits for the first page of drafts to load.
  const renderDrafts = async (...ids: string[]) => {
    listReturns(...ids);
    const user = userEvent.setup();
    render(<Draft />);
    await screen.findByTestId(`draft-row-${ids[0]}`);
    return user;
  };

  const renderWithSelection = async () => {
    const user = await renderDrafts('1');
    await user.click(screen.getByTestId('checkbox-1'));
    return user;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should render empty state when no drafts', async () => {
    listReturns();
    render(<Draft />);

    expect(await screen.findByText('No drafts yet')).toBeInTheDocument();
    expect(screen.getByText('Upload your first deviation to get started')).toBeInTheDocument();
  });

  it('should render loading state', () => {
    vi.mocked(deviations.list).mockReturnValue(new Promise(() => {}));
    render(<Draft />);

    expect(document.querySelector('.animate-spin')).toBeInTheDocument();
  });

  it('should render draft list with count', async () => {
    await renderDrafts('1', '2', '3');

    expect(screen.getByText('Showing 3 of 3 drafts')).toBeInTheDocument();
    expect(screen.getByTestId('draft-row-2')).toBeInTheDocument();
    expect(screen.getByTestId('draft-row-3')).toBeInTheDocument();
  });

  it('should handle select all checkbox', async () => {
    const user = await renderDrafts('1', '2');

    await user.click(screen.getAllByRole('checkbox')[0]);

    expect(screen.getByTestId('checkbox-1')).toBeChecked();
    expect(screen.getByTestId('checkbox-2')).toBeChecked();
  });

  it('should handle individual draft selection', async () => {
    const user = await renderDrafts('1', '2');

    await user.click(screen.getByTestId('checkbox-1'));

    expect(screen.getByTestId('checkbox-1')).toBeChecked();
    expect(screen.getByTestId('checkbox-2')).not.toBeChecked();
  });

  it('should enable bulk operations when items selected', async () => {
    await renderWithSelection();

    expect(screen.getByRole('button', { name: 'Delete Selected' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schedule Selected' })).toBeInTheDocument();
  });

  it('should handle bulk delete with confirmation', async () => {
    vi.mocked(deviations.batchDelete).mockResolvedValue({} as any);
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Delete Selected' }));
    expect(await screen.findByText('Delete 1 draft?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(deviations.batchDelete).toHaveBeenCalledWith(['1']));
  });

  it('says why a draft was not deleted', async () => {
    const error = 'This post may already be live on DeviantArt';
    vi.mocked(deviations.batchDelete).mockResolvedValue({ errors: [{ id: '1', error }] } as any);
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Delete Selected' }));
    await user.click(await screen.findByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: '1 not deleted', description: error })
      )
    );
  });

  it('should keep Schedule Selected disabled until a date is picked', async () => {
    await renderWithSelection();

    expect(screen.getByRole('button', { name: 'Schedule Selected' })).toBeDisabled();
  });

  it('should offer tag assignment', async () => {
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Tags' }));

    expect(await screen.findByPlaceholderText('Add tag and press Enter...')).toBeInTheDocument();
  });

  it('should offer folder assignment', async () => {
    await renderWithSelection();

    expect(screen.getByRole('button', { name: 'Folder' })).toBeInTheDocument();
  });

  it('should offer description assignment', async () => {
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Description' }));

    expect(await screen.findByPlaceholderText('Enter description...')).toBeInTheDocument();
  });

  it('should clear selection', async () => {
    const user = await renderWithSelection();

    await user.click(screen.getByRole('button', { name: 'Clear selection' }));

    expect(screen.getByTestId('checkbox-1')).not.toBeChecked();
  });

  it('should open the upload mode dialog', async () => {
    const user = await renderDrafts('1');

    await user.click(screen.getByRole('button', { name: 'Upload' }));

    expect(screen.getByTestId('upload-mode-dialog')).toBeInTheDocument();
  });

  // Known fault C1: the optimistic updates read the paged cache as a flat list,
  // throw in onMutate, and the request is never sent.
  describe('bulk edits (C1)', () => {
    const expectUpdate = (data: object) =>
      waitFor(() => expect(deviations.update).toHaveBeenCalledWith('1', data));

    beforeEach(() => {
      vi.mocked(deviations.update).mockResolvedValue({ id: '1' } as any);
    });

    // The API refuses a date on a draft, so picking one must only be remembered
    // until Schedule Selected sends it. Today picking also starts a mutation that
    // fails with an error toast.
    it.fails('C1: should keep a picked date for Schedule Selected', async () => {
      vi.mocked(deviations.batchSchedule).mockResolvedValue({} as any);
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Pick date' }));
      await user.click(screen.getByRole('button', { name: 'Schedule Selected' }));

      await waitFor(() =>
        expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Scheduled' }))
      );
      expect(deviations.batchSchedule).toHaveBeenCalledWith(['1'], '2030-01-01T10:00:00.000Z');
      expect(deviations.update).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });

    it.fails('C1: should assign folders', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Select Gallery' }));

      await expectUpdate({ galleryIds: ['gallery1'] });
    });

    it.fails('C1: should assign tags', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Tags' }));
      await user.type(
        await screen.findByPlaceholderText('Add tag and press Enter...'),
        'tag1{Enter}'
      );
      await user.click(screen.getByRole('button', { name: 'Apply' }));

      await expectUpdate({ tags: ['tag1'] });
    });

    it.fails('C1: should assign a description', async () => {
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Description' }));
      await user.type(await screen.findByPlaceholderText('Enter description...'), 'Hello');
      await user.click(screen.getByRole('button', { name: 'Apply' }));

      await expectUpdate({ description: 'Hello' });
    });

    it.fails('C1: should show the server reason when a bulk edit fails', async () => {
      vi.mocked(deviations.update).mockRejectedValue(new Error('Server said no'));
      const user = await renderWithSelection();

      await user.click(screen.getByRole('button', { name: 'Select Gallery' }));

      await waitFor(() =>
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({ description: 'Server said no' })
        )
      );
    });
  });
});
