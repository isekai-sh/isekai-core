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
import RequestsPage from './RequestsPage';

afterEach(() => vi.unstubAllGlobals());

const waiting = () => screen.queryByRole('heading', { name: 'Waiting for you' });
const approvals = (sent: { method: string; url: string }[]) =>
  sent.filter(({ url }) => url.endsWith('/approve'));

it('asks before publishing, names the account, and sends it once', async () => {
  const { sent } = signInToFakeApi();
  const user = userEvent.setup();
  render(<RequestsPage />);

  await user.click(await screen.findByRole('button', { name: 'Publish to mira' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Publish 2 posts now?');
  expect(screen.getByRole('alertdialog')).toHaveTextContent('To mira. They are public at once.');
  expect(approvals(sent)).toHaveLength(0);

  await user.dblClick(screen.getByRole('button', { name: 'Publish to mira' }));

  await waitFor(() => expect(waiting()).not.toBeInTheDocument());
  expect(approvals(sent)).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Refuse' })).not.toBeInTheDocument();
});

it('refuses without publishing', async () => {
  const { sent } = signInToFakeApi();
  render(<RequestsPage />);

  await userEvent.click(await screen.findByRole('button', { name: 'Refuse' }));

  await waitFor(() => expect(waiting()).not.toBeInTheDocument());
  expect(approvals(sent)).toHaveLength(0);
});

it('says why it cannot publish while posting is paused', async () => {
  signInToFakeApi('paused');
  render(<RequestsPage />);

  expect(await screen.findByText(/Posting is paused\. Resume it/)).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Publish to mira' })).toBeDisabled()
  );
});

it('says when no agent has asked for anything', async () => {
  signInToFakeApi('empty');
  render(<RequestsPage />);

  expect(await screen.findByText('No agent has asked for anything.')).toBeInTheDocument();
});
