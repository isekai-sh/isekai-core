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
import { admin } from '@/lib/api';
import { Settings } from './Settings';
import { useAuthStore } from '@/stores/auth';

vi.mock('@/stores/auth');

describe('Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should render page title', () => {
    vi.mocked(useAuthStore).mockReturnValue({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.getByText('Settings')).toBeInTheDocument();
  });

  it('should render Connected Account section', () => {
    vi.mocked(useAuthStore).mockReturnValue({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.getByText('Connected Account')).toBeInTheDocument();
    expect(screen.getByText('Your connected DeviantArt account')).toBeInTheDocument();
  });

  it('should display user information with avatar', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: '12345',
      avatarUrl: 'https://example.com/avatar.png',
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    const avatar = screen.getByAltText('testuser');
    expect(avatar).toBeInTheDocument();
    expect(avatar).toHaveAttribute('src', 'https://example.com/avatar.png');
    expect(avatar).toHaveClass('h-20', 'w-20', 'rounded-full');

    expect(screen.getByText('testuser')).toBeInTheDocument();
    expect(screen.getByText('DeviantArt ID: 12345')).toBeInTheDocument();
  });

  it('should display user information without avatar', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: '12345',
      avatarUrl: null,
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.queryByAltText('testuser')).not.toBeInTheDocument();
    expect(screen.getByText('T')).toBeInTheDocument(); // First letter of username
    expect(screen.getByText('testuser')).toBeInTheDocument();
    expect(screen.getByText('DeviantArt ID: 12345')).toBeInTheDocument();
  });

  it('should display user information with empty avatar URL', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: '12345',
      avatarUrl: '',
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.queryByAltText('testuser')).not.toBeInTheDocument();
    expect(screen.getByText('T')).toBeInTheDocument(); // First letter of username
  });

  it('should display fallback avatar for lowercase username', () => {
    const mockUser = {
      id: 'user1',
      username: 'lowercaseuser',
      deviantartId: '12345',
      avatarUrl: null,
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.getByText('L')).toBeInTheDocument(); // First letter uppercased
  });

  it('should handle user with undefined username', () => {
    const mockUser = {
      id: 'user1',
      username: undefined,
      deviantartId: '12345',
      avatarUrl: null,
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser as any,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.getByText('DeviantArt ID: 12345')).toBeInTheDocument();
  });

  it('should handle user with undefined deviantartId', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: undefined,
      avatarUrl: 'https://example.com/avatar.png',
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser as any,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.getByText('testuser')).toBeInTheDocument();
  });

  it('should render correctly when user is null', () => {
    vi.mocked(useAuthStore).mockReturnValue({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('Connected Account')).toBeInTheDocument();
    // Should not crash when user is null
  });

  it('should have proper card structure', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: '12345',
      avatarUrl: 'https://example.com/avatar.png',
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    const card = screen.getByText('Connected Account').closest('.rounded-lg');
    expect(card).toContainElement(screen.getByText('DeviantArt ID: 12345'));
  });

  it('should display avatar with correct styling', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: '12345',
      avatarUrl: 'https://example.com/avatar.png',
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    render(<Settings />);

    const avatar = screen.getByAltText('testuser');
    expect(avatar.className).toContain('h-20');
    expect(avatar.className).toContain('w-20');
    expect(avatar.className).toContain('rounded-full');
  });

  it('should display fallback avatar with correct styling', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: '12345',
      avatarUrl: null,
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    const { container } = render(<Settings />);

    const fallbackAvatar = container.querySelector('.h-20.w-20.rounded-full');
    expect(fallbackAvatar).toHaveTextContent('T');
  });

  it('should display username with correct styling', () => {
    const mockUser = {
      id: 'user1',
      username: 'testuser',
      deviantartId: '12345',
      avatarUrl: 'https://example.com/avatar.png',
    };

    vi.mocked(useAuthStore).mockReturnValue({
      user: mockUser,
      isAuthenticated: true,
      isLoading: false,
      error: null,
      fetchUser: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    });

    const { container } = render(<Settings />);

    const username = container.querySelector('.text-2xl.font-bold');
    expect(username).toHaveTextContent('testuser');
  });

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

    beforeEach(() => {
      window.history.pushState({}, '', '/settings?tab=team');
      vi.mocked(useAuthStore).mockReturnValue({ user: null, isAdmin: true } as never);
    });
    afterEach(() => {
      window.history.pushState({}, '', '/');
      vi.restoreAllMocks();
    });

    async function openDialog(mayBeLiveCount: number) {
      vi.spyOn(admin, 'getTeam').mockResolvedValue({ users: [{ ...member, mayBeLiveCount }] });
      const remove = vi
        .spyOn(admin, 'removeTeamMember')
        .mockResolvedValue({ success: true, message: '', cleanup: null });
      const { container } = render(<Settings />);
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
