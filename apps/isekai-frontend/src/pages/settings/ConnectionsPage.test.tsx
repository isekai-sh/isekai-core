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
import { render, screen, waitFor, within } from '@/test-helpers/test-utils';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { toRow } from '@/fixtures/rows';
import { connectionKeys } from '@/lib/query-keys';
import ConnectionsPage from './ConnectionsPage';
import { serverAddress } from './connections/address';

/** Which way the browser lets a page copy */
function clipboard(writeText: (() => Promise<void>) | undefined, execCommand: () => boolean) {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText && { writeText },
    configurable: true,
  });
  document.execCommand = vi.fn(execCommand);
}

async function makeUploadKey(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Create a key for ComfyUI' }));
  await user.click(screen.getByRole('button', { name: 'Create key' }));
  return within(await screen.findByRole('dialog', { name: 'Your new upload key' }));
}

afterEach(() => vi.unstubAllGlobals());

describe('copying a new key (M26)', () => {
  it('never says "Copied" when the browser refused, and leaves the key selected', async () => {
    signInToFakeApi();
    const user = userEvent.setup();
    clipboard(
      () => Promise.reject(new Error('denied')),
      () => false
    );
    render(<ConnectionsPage />);

    const dialog = await makeUploadKey(user);
    await user.click(dialog.getByRole('button', { name: 'Copy key' }));

    expect(await dialog.findByRole('alert')).toHaveTextContent('Copying did not work');
    expect(dialog.queryByText('Copied')).not.toBeInTheDocument();
    const field = dialog.getByLabelText('Upload key') as HTMLTextAreaElement;
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe(field.value);
  });

  it('copies over plain HTTP, where there is no clipboard object', async () => {
    signInToFakeApi();
    const user = userEvent.setup();
    clipboard(undefined, () => true);
    render(<ConnectionsPage />);

    const dialog = await makeUploadKey(user);
    await user.click(dialog.getByRole('button', { name: 'Copy key' }));

    expect(await dialog.findByText('Copied')).toBeInTheDocument();
    expect(document.execCommand).toHaveBeenCalledWith('copy');
  });
});

describe('connecting an agent', () => {
  it('makes a key and hands over the command, once', async () => {
    const { sent } = signInToFakeApi();
    const user = userEvent.setup();
    render(<ConnectionsPage />);

    await user.click(await screen.findByRole('button', { name: 'Connect an agent' }));
    await user.click(screen.getByRole('checkbox', { name: 'Automations' }));
    await user.click(screen.getByRole('button', { name: 'Create key and show command' }));

    const command = (await screen.findByLabelText('Command')) as HTMLTextAreaElement;
    expect(command.value).toBe(
      'claude mcp add --transport http isekai https://isekai.example/mcp --header "Authorization: Bearer isa_only_an_example_not_a_real_key_0123456789"'
    );
    const created = sent.find(({ method, url }) => method === 'POST' && url === '/agent-keys');
    expect(created?.body).toMatchObject({
      // The account has a Claude already
      name: 'Claude 2',
      accountIds: ['account-mira'],
      permissions: ['edit', 'schedule', 'publish', 'automations'],
      publishNeedsApproval: true,
    });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
  });

  it('asks before an account leaves the key of somebody else', async () => {
    const { sent } = signInToFakeApi();
    const user = userEvent.setup();
    render(<ConnectionsPage />);

    await user.click(await screen.findByRole('button', { name: 'Remove my account' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('cannot be added to that key again');
    expect(sent.some(({ method }) => method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Remove my account' }));

    await waitFor(() =>
      expect(sent).toContainEqual(
        expect.objectContaining({
          method: 'DELETE',
          url: '/agent-keys/agent-of-another/accounts/me',
        })
      )
    );
  });
});

describe('images from ComfyUI', () => {
  it('turns "waiting" into "received" when the first image arrives', async () => {
    const { data } = signInToFakeApi();
    const posts = data.posts;
    data.posts = [];
    const { queryClient } = render(<ConnectionsPage />);
    expect(await screen.findByText('Waiting for the first image...')).toBeInTheDocument();

    data.posts = [posts[0]];
    await queryClient.invalidateQueries({ queryKey: connectionKeys.all });

    expect(await screen.findByText('Received')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: toRow(posts[0]).title })).toBeInTheDocument();
  });

  it('gives the address that the app itself reaches', () => {
    const connections = {
      uploadAddress: 'http://behind-a-proxy:4000',
      helper: { state: 'never' as const, lastSeenAt: null },
      lastImage: null,
    };
    expect(serverAddress(connections, 'https://art.example.test/api')).toBe(
      'https://art.example.test'
    );
    expect(serverAddress(connections, '/api')).toBe('http://behind-a-proxy:4000');
  });
});

it('revokes an upload key only after the question', async () => {
  const { sent } = signInToFakeApi();
  const user = userEvent.setup();
  render(<ConnectionsPage />);

  await user.click(await screen.findByRole('button', { name: 'Revoke ComfyUI at home' }));
  expect(sent.some(({ method }) => method === 'DELETE')).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Revoke key' }));

  await waitFor(() =>
    expect(sent).toContainEqual(
      expect.objectContaining({ method: 'DELETE', url: '/api-keys/key-1' })
    )
  );
});
