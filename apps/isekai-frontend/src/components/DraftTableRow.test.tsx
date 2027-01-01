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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import userEvent from '@testing-library/user-event';
import { DraftTableRow } from './DraftTableRow';
import { deviations } from '@/lib/api';
import type { Deviation } from '@isekai/shared';

vi.mock('@/lib/api', () => ({
  deviations: { update: vi.fn(), schedule: vi.fn() },
}));

vi.mock('@/components/ui/date-time-picker', () => ({
  DateTimePicker: ({ setDate }: { setDate: (date: Date) => void }) => (
    <button onClick={() => setDate(new Date('2030-01-01T10:00:00Z'))}>Pick date</button>
  ),
}));

vi.mock('@/components/GallerySelector', () => ({ GallerySelector: () => null }));

vi.mock('@/components/TemplateSelector', () => ({
  TagTemplateSelector: () => null,
  DescriptionTemplateSelector: () => null,
}));

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

const draft = {
  id: 'draft-1',
  title: 'Draft 1',
  status: 'draft',
  tags: ['one'],
  description: '',
  galleryIds: [],
  files: [],
  scheduledAt: null,
  curationStatus: 'curated',
} as unknown as Deviation;

const row = (data: Deviation) => (
  <table>
    <tbody>
      <DraftTableRow draft={data} isSelected={false} onSelect={vi.fn()} />
    </tbody>
  </table>
);

describe('DraftTableRow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(deviations.update).mockResolvedValue(draft as any);
    vi.mocked(deviations.schedule).mockResolvedValue(draft as any);
  });

  const renderAndPickDate = async () => {
    const user = userEvent.setup();
    const view = render(row(draft));
    const cells = screen.getAllByRole('cell');
    await user.click(cells[cells.length - 2].querySelector('button')!);
    await user.click(await screen.findByRole('button', { name: 'Pick date' }));
    await user.keyboard('{Escape}');
    return { user, view };
  };

  it('sends a picked date only with Schedule', async () => {
    const { user } = await renderAndPickDate();
    await user.click(screen.getByRole('button', { name: 'Schedule' }));

    await waitFor(() =>
      expect(deviations.schedule).toHaveBeenCalledWith('draft-1', '2030-01-01T10:00:00.000Z')
    );
    expect(deviations.update).not.toHaveBeenCalled();
  });

  it('keeps the picked date when the draft is refreshed', async () => {
    const { user, view } = await renderAndPickDate();
    view.rerender(row({ ...draft, tags: ['one', 'two'] }));
    await user.click(screen.getByRole('button', { name: 'Schedule' }));

    await waitFor(() =>
      expect(deviations.schedule).toHaveBeenCalledWith('draft-1', '2030-01-01T10:00:00.000Z')
    );
  });
});
