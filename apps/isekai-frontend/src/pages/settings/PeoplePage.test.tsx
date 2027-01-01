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
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { admin } from '@/lib/api/server';
import { useSessionStore } from '@/stores/session';
import PeoplePage from './PeoplePage';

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
  vi.unstubAllGlobals();
});

it('tells a member who may open it', async () => {
  const { data } = signInToFakeApi();
  useSessionStore.setState({ account: { ...data.account, isAdmin: false } });
  render(<PeoplePage />);
  expect(await screen.findByText(/^Only an admin/)).toBeInTheDocument();
});

describe('roles', () => {
  const mira = { ...member, id: 'mira', daUsername: 'mira', role: 'admin' as const };

  it('makes somebody an admin, with a way back', async () => {
    signInToFakeApi();
    vi.spyOn(admin, 'getTeam').mockResolvedValue({ users: [mira, member] });
    const setRole = vi
      .spyOn(admin, 'setRole')
      .mockImplementation(async (id, role) => ({ id, role }));
    render(<PeoplePage />);

    await userEvent.click(await screen.findByRole('button', { name: 'Make admin: artist' }));
    await waitFor(() => expect(setRole).toHaveBeenCalledWith('member-1', 'admin'));
    // The only admin cannot give it up
    expect(screen.queryByRole('button', { name: 'Make member: mira' })).not.toBeInTheDocument();
  });

  it('asks before somebody gives up their own role', async () => {
    signInToFakeApi();
    vi.spyOn(admin, 'getTeam').mockResolvedValue({ users: [mira, { ...member, role: 'admin' }] });
    const setRole = vi.spyOn(admin, 'setRole').mockResolvedValue({ id: 'mira', role: 'member' });
    render(<PeoplePage />);

    await userEvent.click(await screen.findByRole('button', { name: 'Make member: mira' }));
    expect(setRole).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Become a member' }));
    await waitFor(() => expect(setRole).toHaveBeenCalledWith('mira', 'member'));
  });
});

describe('removing a person', () => {
  async function ask(mayBeLiveCount: number) {
    signInToFakeApi();
    vi.spyOn(admin, 'getTeam').mockResolvedValue({ users: [{ ...member, mayBeLiveCount }] });
    const remove = vi
      .spyOn(admin, 'removeTeamMember')
      .mockResolvedValue({ success: true, message: '', cleanup: null });
    render(<PeoplePage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove artist' }));
    await screen.findByRole('alertdialog');
    return remove;
  }
  const confirm = () => userEvent.click(screen.getByRole('button', { name: 'Remove for good' }));

  it('warns about posts that may already be live, and says so to the server', async () => {
    const remove = await ask(2);
    expect(screen.getByRole('alert')).toHaveTextContent('2 of their posts may already be live');

    await confirm();
    await waitFor(() => expect(remove).toHaveBeenCalledWith('member-1', { mayBeLive: true }));
  });

  it('does not claim a warning that was not shown', async () => {
    const remove = await ask(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await confirm();
    await waitFor(() => expect(remove).toHaveBeenCalledWith('member-1', { mayBeLive: false }));
  });

  it('says why it was refused, and loads the people again so that the question warns', async () => {
    const remove = await ask(0);
    remove.mockRejectedValue(new Error('1 post may already be live'));

    await confirm();

    expect(await screen.findByText('1 post may already be live')).toBeInTheDocument();
    expect(admin.getTeam).toHaveBeenCalledTimes(2);
  });
});
