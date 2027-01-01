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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { FolderField } from '@/components/fields/FolderField';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { renderAt } from '@/test-helpers/outage';
import { render, screen, waitFor, within } from '@/test-helpers/test-utils';
import FolderPage from './FolderPage';
import FoldersPage from './FoldersPage';

const notify = vi.hoisted(() => vi.fn());
vi.mock('@/components/shared/notify', () => ({ notify }));

let fake: ReturnType<typeof signInToFakeApi>;
const writes = () => fake.sent.filter(({ method }) => method !== 'GET');

const name = (index: number) => `Set ${String(index).padStart(3, '0')}`;
const folder = (index: number) => ({
  folderid: `f${index}`,
  parent: null,
  name: name(index),
  description: 'Old words',
  size: 3,
});

const open = () => {
  renderAt('/folders', '/folders', <FoldersPage />);
  return userEvent.setup();
};
const names = () =>
  screen.getAllByRole('link').map((link) => link.querySelector('.truncate')!.textContent);

beforeEach(() => {
  fake = signInToFakeApi();
  fake.data.folders = Array.from({ length: 120 }, (_, index) => folder(119 - index));
});
afterEach(() => vi.unstubAllGlobals());

describe('Folders', () => {
  it('lists all of 120 folders and moves one of them (M13, M14)', async () => {
    const user = open();
    await screen.findByText(name(0));
    expect(names()).toHaveLength(120);

    await user.click(screen.getByRole('button', { name: `Actions for ${name(0)}` }));
    await user.click(screen.getByRole('menuitem', { name: 'Move to the top' }));

    await waitFor(() => expect(names()[0]).toBe(name(0)));
    expect(names()).toHaveLength(120);
    expect(writes()[0]).toMatchObject({ url: '/galleries/folders/order' });
    expect(writes()[0].body.folderids).toHaveLength(120);
    expect(writes()[0].body.folderids.slice(0, 2)).toEqual(['f0', 'f119']);
  });

  it('moves a folder that was searched for to a place by name', async () => {
    const user = open();
    await screen.findByText(name(0));
    await user.click(screen.getByRole('searchbox'));
    await user.paste(name(5));

    await user.click(screen.getByRole('button', { name: `Actions for ${name(5)}` }));
    await user.click(screen.getByRole('menuitem', { name: 'Move' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'Move' })).toBeDisabled();
    await user.selectOptions(dialog.getByLabelText('Place'), `After ${name(118)}`);
    await user.click(dialog.getByRole('button', { name: 'Move' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body.folderids.slice(0, 4)).toEqual(['f119', 'f118', 'f5', 'f117']);
  }, 15_000);

  it('sorts only the view, and asks before it changes DeviantArt (M16)', async () => {
    const user = open();
    await screen.findByText(name(0));

    await user.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'A to Z');
    expect(names()[0]).toBe(name(0));
    expect(screen.getByText('Only this view is sorted.')).toBeInTheDocument();
    expect(writes()).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Use this order on DeviantArt' }));
    expect(writes()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Change the order' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body.folderids.slice(0, 2)).toEqual(['f0', 'f1']);
  });

  it('puts the order back when DeviantArt refuses it', async () => {
    const real = fake.api.handle;
    fake.api.handle = (request) =>
      request.method === 'PATCH'
        ? { status: 502, body: { message: 'DeviantArt said no' }, delayMs: 0 }
        : real(request);
    const user = open();
    await screen.findByText(name(0));

    await user.click(screen.getByRole('button', { name: `Actions for ${name(0)}` }));
    await user.click(screen.getByRole('menuitem', { name: 'Move to the top' }));

    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith('DeviantArt said no', { tone: 'error' })
    );
    expect(names()[0]).toBe(name(119));
  });

  it('shows an error, not a shorter list, when a later page fails (FL13)', async () => {
    const real = fake.api.handle;
    fake.api.handle = (request) =>
      request.url.includes('offset=50')
        ? { status: 500, body: { message: 'Page two is broken' }, delayMs: 0 }
        : real(request);
    open();

    expect(await screen.findByText('Folders could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText(name(119))).not.toBeInTheDocument();
  });

  it('saves a cleared description, and starts fresh each time it opens (H13, FL2)', async () => {
    const user = open();
    await screen.findByText(name(0));
    const edit = async () => {
      await user.click(screen.getByRole('button', { name: `Actions for ${name(0)}` }));
      await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
      return within(screen.getByRole('dialog'));
    };

    let dialog = await edit();
    await user.type(dialog.getByLabelText('Name'), ' unsaved');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    dialog = await edit();
    expect(dialog.getByLabelText('Name')).toHaveValue(name(0));

    await user.clear(dialog.getByLabelText('Description'));
    await user.click(dialog.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ url: '/galleries/folders/f0' });
    expect(writes()[0].body).toEqual({ description: '' });
  });

  it('asks before deleting', async () => {
    const user = open();
    await screen.findByText(name(0));

    await user.click(screen.getByRole('button', { name: `Actions for ${name(0)}` }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(writes()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Delete folder' }));

    await waitFor(() => expect(screen.queryByText(name(0))).not.toBeInTheDocument());
  });

  it('lets any of the 120 folders be chosen (M13)', async () => {
    const onChange = vi.fn();
    render(<FolderField value={[]} onChange={onChange} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Choose folders' }));
    await user.type(await screen.findByRole('searchbox'), name(0));
    await user.click(screen.getByRole('checkbox', { name: name(0) }));

    expect(onChange).toHaveBeenCalledWith(['f0']);
  });

  it('opens a folder past the first 50, with links to its posts', async () => {
    renderAt('/folders/f7', '/folders/:id', <FolderPage />);

    expect(await screen.findByRole('heading', { name: new RegExp(name(7)) })).toBeInTheDocument();
    const links = await screen.findAllByRole('link', { name: /Opens on DeviantArt/ });
    expect(links).toHaveLength(3);
    expect(links[0]).toHaveAttribute('target', '_blank');
  });
});
