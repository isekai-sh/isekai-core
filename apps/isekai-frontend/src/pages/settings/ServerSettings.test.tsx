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

import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import userEvent from '@testing-library/user-event';
import { admin } from '@/lib/api/server';
import { ServerSettings } from './ServerSettings';

describe('ServerSettings', () => {
  describe('removing a team member', () => {
    const member = {
      id: 'member-1',
      daUserId: 'da-1',
      daUsername: 'artist',
      daAvatar: null,
      role: 'member' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastLoginAt: null,
      mayBeLiveCount: 0,
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function openDialog(mayBeLiveCount: number) {
      vi.spyOn(admin, 'getTeam').mockResolvedValue({ users: [{ ...member, mayBeLiveCount }] });
      const remove = vi
        .spyOn(admin, 'removeTeamMember')
        .mockResolvedValue({ success: true, message: '', cleanup: null });
      const { container } = render(<ServerSettings tab="team" />);
      await screen.findByText('artist');
      await userEvent.click(container.querySelector('button[aria-haspopup="dialog"]')!);
      await screen.findByRole('alertdialog');
      return remove;
    }

    it('warns about posts that may already be live, and says so to the server', async () => {
      const remove = await openDialog(2);
      expect(screen.getByRole('alert')).toHaveTextContent('2 of their posts may already be live');

      await userEvent.click(screen.getByRole('button', { name: 'Remove Member' }));
      await waitFor(() => expect(remove).toHaveBeenCalledWith('member-1', { mayBeLive: true }));
    });

    it('does not claim a warning that was not shown', async () => {
      const remove = await openDialog(0);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Remove Member' }));
      await waitFor(() => expect(remove).toHaveBeenCalledWith('member-1', { mayBeLive: false }));
    });

    it('loads the team again after a refusal, so that the next dialog warns', async () => {
      const remove = await openDialog(0);
      remove.mockRejectedValue(new Error('1 post may already be live'));

      await userEvent.click(screen.getByRole('button', { name: 'Remove Member' }));
      await waitFor(() => expect(admin.getTeam).toHaveBeenCalledTimes(2));
    });
  });
});
