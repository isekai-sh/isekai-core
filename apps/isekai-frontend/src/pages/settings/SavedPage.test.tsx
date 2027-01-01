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

import { afterEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { Toaster } from '@/components/ui/toaster';
import SavedPage from './SavedPage';

afterEach(() => vi.unstubAllGlobals());

const page = (
  <>
    <SavedPage />
    <Toaster />
  </>
);

it('puts deleted tags back with Undo (FL10)', async () => {
  const { data } = signInToFakeApi();
  const user = userEvent.setup();
  render(page);

  await user.click(await screen.findByRole('button', { name: 'Delete Forest' }));
  await waitFor(() => expect(screen.queryByText('Forest')).not.toBeInTheDocument());

  await user.click(await screen.findByRole('button', { name: 'Undo' }));

  expect(await screen.findByText('Forest')).toBeInTheDocument();
  expect(data.templates.find(({ name }) => name === 'Forest')?.content).toEqual({
    tags: ['forest', 'fantasy', 'green'],
  });
});

it('saves a new set of tags, split at commas', async () => {
  const { sent } = signInToFakeApi();
  const user = userEvent.setup();
  render(page);

  await user.click(await screen.findByRole('button', { name: 'New saved tags' }));
  await user.type(screen.getByLabelText('Name'), 'Sea');
  await user.type(screen.getByLabelText('Add a tag'), 'sea, waves,foam{Enter}{Backspace}');
  await user.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() =>
    expect(sent.find(({ method }) => method === 'POST')?.body).toEqual({
      type: 'tag',
      name: 'Sea',
      content: { tags: ['sea', 'waves'] },
    })
  );
});
