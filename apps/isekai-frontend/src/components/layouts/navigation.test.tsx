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
import userEvent from '@testing-library/user-event';
import { render, screen, within } from '@/test-helpers/test-utils';
import { FixedLayout } from '@/components/FixedLayout';
import { ScrollableLayout } from '@/components/ScrollableLayout';
import { deviations, review } from '@/lib/api';

vi.mock('@/lib/api', () => ({
  auth: {},
  config: {},
  deviations: { list: vi.fn() },
  review: { list: vi.fn() },
}));
vi.mock('@/components/nav-user-dropdown', () => ({ NavUserDropdown: () => null }));
vi.mock('@/components/AuthHealthBanner', () => ({ AuthHealthBanner: () => null }));
vi.mock('@/stores/whitelabel', () => ({ useWhitelabelStore: () => ({ config: null }) }));

describe.each([
  ['FixedLayout', FixedLayout],
  ['ScrollableLayout', ScrollableLayout],
])('navigation in %s', (_name, Layout) => {
  beforeEach(() => {
    vi.mocked(review.list).mockResolvedValue({ deviations: [], total: 2 } as any);
    vi.mocked(deviations.list).mockResolvedValue({ deviations: [], total: 3 } as any);
  });

  it('links to the failed deviations with their count', async () => {
    const user = userEvent.setup();
    render(<Layout />);

    // Review and failed together
    const menu = await screen.findByRole('button', { name: 'Deviation 5' });
    await user.click(menu);

    const item = await screen.findByRole('menuitem', { name: 'Failed 3' });
    expect(item).toHaveAttribute('href', '/failed');
    expect(deviations.list).toHaveBeenCalledWith({ status: 'failed', limit: 1 });
  });

  it('shows the count under More on a narrow screen', async () => {
    const user = userEvent.setup();
    render(<Layout />);

    await user.click(await screen.findByRole('button', { name: '3 More' }));

    const link = await within(await screen.findByRole('dialog')).findByRole('link', {
      name: '3 Failed',
    });
    expect(link).toHaveAttribute('href', '/failed');
  });
});
