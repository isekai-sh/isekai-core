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
import { render, screen, waitFor, within } from '@/test-helpers/test-utils';
import { toast } from '@/hooks/use-toast';
import { deviations } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import type { Deviation } from '@isekai/shared';
import { Failed } from './Failed';

vi.mock('@/lib/api', () => ({
  auth: {},
  deviations: {
    list: vi.fn(),
    publishNow: vi.fn(),
    schedule: vi.fn(),
    returnToDraft: vi.fn(),
    delete: vi.fn(),
    confirmLive: vi.fn(),
    publishAgain: vi.fn(),
    batchPublishNow: vi.fn(),
    batchSchedule: vi.fn(),
    batchReturnToDraft: vi.fn(),
    batchDelete: vi.fn(),
  },
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/components/ui/date-time-picker', () => ({
  DateTimePicker: ({ setDate }: { setDate: (date: Date) => void }) => (
    <button onClick={() => setDate(new Date('2030-01-01T10:00:00Z'))}>Pick date</button>
  ),
}));

const api = vi.mocked(deviations);
const DATE = '2030-01-01T10:00:00.000Z';

/** What the server has. The mocked routes change it, so the page shows what a reload gives. */
let posts: any[] = [];
const addPost = (id: string, fields: object = {}, fileStates = ['failed']) => {
  posts.push({
    id,
    title: `Title ${id}`,
    status: 'failed',
    tags: [],
    errorMessage: 'DeviantArt publish error: 503',
    failedAt: '2029-05-04T12:00:00Z',
    mayBeLive: fileStates.some((state) => state === 'unknown'),
    files: fileStates.map((publishState, index) => ({
      id: `${id}-${index + 1}`,
      originalFilename: `${id}-${index + 1}.png`,
      storageUrl: `https://example.com/${id}-${index + 1}.png`,
      publishState,
      publishStartedAt: publishState === 'unknown' ? '2029-05-04T11:00:00Z' : null,
    })),
    ...fields,
  });
};
const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status });
const setStatus = (ids: string[], status: string) => {
  posts = posts.map((post) => (ids.includes(post.id) ? { ...post, status } : post));
};
/** A batch route that refuses some posts. */
const batch = (status: string, refuse: Record<string, string>) => async (ids: string[]) => {
  setStatus(
    ids.filter((id) => !refuse[id]),
    status
  );
  const errors = Object.entries(refuse).map(([id, error]) => ({ id, error }));
  return { deviations: [], success: true, deletedCount: 0, errors } as any;
};

const open = async () => {
  const user = userEvent.setup();
  const view = render(<Failed />);
  await screen.findByText(posts[0].title);
  return { user, ...view };
};
const row = (id: string) => screen.getByRole('link', { name: `Title ${id}` }).closest('tr')!;
const choose = async (user: ReturnType<typeof userEvent.setup>, id: string, item: string) => {
  await user.click(screen.getByRole('button', { name: `More actions for Title ${id}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
};

beforeEach(() => {
  vi.resetAllMocks();
  posts = [];
  useAuthStore.setState({ user: { username: 'artist' } as any });
  api.list.mockImplementation(async ({ page = 1, limit = 20 } = {}) => {
    const failed = posts.filter((post) => post.status === 'failed');
    return {
      deviations: failed.slice((page - 1) * limit, page * limit) as Deviation[],
      total: failed.length,
    };
  });
});

describe('the list', () => {
  it('shows the image, account, reason and time of each failure', async () => {
    addPost('1');
    await open();

    const cells = within(row('1'));
    expect(row('1').querySelector('img')).toHaveAttribute('src', 'https://example.com/1-1.png');
    expect(cells.getByText('@artist', { exact: false })).toBeInTheDocument();
    expect(cells.getByText(/DeviantArt had a problem on its side/)).toBeInTheDocument();
    expect(cells.getAllByText(/Fri, May 4/).length).toBeGreaterThan(0);
    expect(screen.getByText('Showing 1 of 1 failed')).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith({ status: 'failed', page: 1, limit: 50 });
  });

  it('says so when nothing failed', async () => {
    render(<Failed />);
    expect(await screen.findByText('No failed deviations')).toBeInTheDocument();
  });

  it('does not look empty when it could not be loaded', async () => {
    addPost('1');
    api.list.mockRejectedValueOnce(new Error('Server is down'));
    const user = userEvent.setup();
    render(<Failed />);

    expect(await screen.findByText('Server is down')).toBeInTheDocument();
    expect(screen.queryByText('No failed deviations')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Title 1')).toBeInTheDocument();
  });
});

describe('one deviation', () => {
  it('is retried and leaves the page', async () => {
    addPost('1');
    addPost('2');
    api.publishNow.mockImplementation(async (id) => (setStatus([id], 'publishing'), {}) as any);
    const { user } = await open();

    await user.click(screen.getByRole('button', { name: 'Retry Title 1' }));

    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Title 1' })).not.toBeInTheDocument()
    );
    expect(api.publishNow).toHaveBeenCalledWith('1');
    expect(screen.getByText('Title 2')).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Publishing' }));
  });

  it('is scheduled for the picked date', async () => {
    addPost('1');
    const { user } = await open();

    await choose(user, '1', 'Schedule');
    expect(screen.getByRole('button', { name: 'Schedule' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Pick date' }));
    await user.click(screen.getByRole('button', { name: 'Schedule' }));

    await waitFor(() => expect(api.schedule).toHaveBeenCalledWith('1', DATE));
  });

  it('goes back to drafts after a warning about automations', async () => {
    addPost('1');
    const { user } = await open();

    await choose(user, '1', 'Back to draft');
    expect(screen.getByText(/An automation that is on can pick up drafts/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move to Drafts' }));

    await waitFor(() => expect(api.returnToDraft).toHaveBeenCalledWith('1'));
  });

  it('is deleted after a confirmation', async () => {
    addPost('1');
    const { user } = await open();

    await choose(user, '1', 'Delete');
    expect(api.delete).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('1', { mayBeLive: false }));
  });

  it('stays with the reason when it is refused', async () => {
    addPost('1');
    api.publishNow.mockRejectedValue(httpError(409, 'This post changed'));
    const { user } = await open();

    await user.click(screen.getByRole('button', { name: 'Retry Title 1' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('1 deviation did not change');
    expect(alert).toHaveTextContent('Title 1: This post changed');
    expect(row('1')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('several deviations', () => {
  const ids = ['1', '2', '3'];
  const openWithSelection = async () => {
    ids.forEach((id) => addPost(id));
    const view = await open();
    await view.user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    return view;
  };

  it.each([
    ['Retry', 'Publish Now', api.batchPublishNow, 'publishing', [ids]],
    ['Schedule', 'Schedule', api.batchSchedule, 'scheduled', [ids, DATE]],
    ['Back to draft', 'Move to Drafts', api.batchReturnToDraft, 'draft', [ids]],
    ['Delete', 'Delete', api.batchDelete, 'deleted', [ids]],
  ])('%s shows which ones were refused', async (action, confirm, request, status, args) => {
    vi.mocked(request).mockImplementation(batch(status, { 2: 'It is locked' }));
    const { user } = await openWithSelection();

    await user.click(screen.getByRole('button', { name: action }));
    if (action === 'Schedule') await user.click(screen.getByRole('button', { name: 'Pick date' }));
    const dialog = screen.getByRole(action === 'Schedule' ? 'dialog' : 'alertdialog');
    await user.click(within(dialog).getByRole('button', { name: confirm }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('1 deviation did not change');
    expect(alert).toHaveTextContent('Title 2: It is locked');
    expect(request).toHaveBeenCalledWith(...args);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: expect.stringContaining('2 deviations') })
    );
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Title 1' })).not.toBeInTheDocument()
    );
    expect(row('2')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select Title 2' })).toBeChecked();
  });

  it('changes nothing on the page when the whole request is refused', async () => {
    api.batchDelete.mockRejectedValue(httpError(429, 'Too many. Wait a few minutes'));
    const { user } = await openWithSelection();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' })
    );

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: expect.stringContaining('Wait a few minutes') })
      )
    );
    expect(screen.getByText('Showing 3 of 3 failed')).toBeInTheDocument();
    expect(screen.getByText('3 selected')).toBeInTheDocument();
  });

  it('only includes what the search shows', async () => {
    api.batchDelete.mockImplementation(batch('deleted', {}));
    const { user } = await openWithSelection();
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    await user.type(screen.getByPlaceholderText('Search failed...'), 'title 3');
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));

    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });
});

describe('a deviation that may be live', () => {
  const check = async (fileStates = ['unknown']) => {
    addPost('1', {}, fileStates);
    addPost('2');
    const view = await open();
    await view.user.click(screen.getByRole('button', { name: 'Check Title 1' }));
    return view;
  };
  /** Like the server: the post is published or sent when no file is uncertain any more. */
  const answer = (fileId: string, publishState: string) => {
    const post = posts[0];
    const files = post.files.map((file: any) =>
      file.id === fileId ? { ...file, publishState } : file
    );
    const mayBeLive = files.some((file: any) => file.publishState === 'unknown');
    const last = publishState === 'published' ? 'published' : 'publishing';
    posts[0] = { ...post, files, mayBeLive, status: mayBeLive ? 'failed' : last };
    return posts[0];
  };
  const LINK = 'https://www.deviantart.com/artist/art/Title-1';
  const link = (name: string) =>
    within(screen.getByRole('form', { name })).getByLabelText('Its link on DeviantArt');
  const button = (form: string, name: string) =>
    within(screen.getByRole('form', { name: form })).getByRole('button', { name });

  it('cannot be retried, scheduled, moved or chosen', async () => {
    addPost('1', {}, ['unknown']);
    addPost('2');
    const { user } = await open();

    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Title 1 must be checked first' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Retry Title 1' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More actions for Title 1' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'Delete',
    ]);
  });

  it('links to the gallery and is saved with its link', async () => {
    api.confirmLive.mockImplementation(async (_id, { fileId }) => answer(fileId, 'published'));
    const { user } = await check();
    expect(screen.getByRole('link', { name: 'Open the gallery of @artist' })).toHaveAttribute(
      'href',
      'https://www.deviantart.com/artist/gallery/all'
    );

    await user.type(link('1-1.png'), LINK);
    await user.click(screen.getByRole('button', { name: 'It is live' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.confirmLive).toHaveBeenCalledWith('1', { url: LINK, fileId: '1-1' });
    expect(screen.queryByRole('link', { name: 'Title 1' })).not.toBeInTheDocument();
  });

  it('is published again only after a warning about a duplicate', async () => {
    api.publishAgain.mockImplementation(async (_id, fileId) => answer(fileId, 'pending'));
    const { user } = await check();

    await user.click(screen.getByRole('button', { name: 'Publish again' }));
    const warning = screen.getByRole('alertdialog');
    expect(warning).toHaveTextContent('creates a duplicate');
    expect(api.publishAgain).not.toHaveBeenCalled();
    await user.click(within(warning).getByRole('button', { name: 'Publish again' }));

    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Title 1' })).not.toBeInTheDocument()
    );
    expect(api.publishAgain).toHaveBeenCalledWith('1', '1-1');
  });

  it('asks about each uncertain image', async () => {
    api.confirmLive.mockImplementation(async (_id, { fileId }) => answer(fileId, 'published'));
    const { user } = await check(['published', 'unknown', 'unknown']);
    expect(screen.queryByRole('form', { name: '1-1.png' })).not.toBeInTheDocument();
    expect(screen.getByText(/2 images have no answer/)).toBeInTheDocument();

    await user.type(link('1-2.png'), LINK);
    await user.click(button('1-2.png', 'It is live'));

    await waitFor(() =>
      expect(screen.queryByRole('form', { name: '1-2.png' })).not.toBeInTheDocument()
    );
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Answer saved' }));
    await user.type(link('1-3.png'), LINK);
    await user.click(button('1-3.png', 'It is live'));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Title 1' })).not.toBeInTheDocument()
    );
    expect(api.confirmLive).toHaveBeenLastCalledWith('1', { url: LINK, fileId: '1-3' });
  });

  it('shows a wrong link next to the image it is for, and keeps it', async () => {
    api.confirmLive.mockRejectedValue(httpError(400, 'This is not a valid link'));
    const { user } = await check(['unknown', 'unknown']);

    await user.type(link('1-2.png'), 'nonsense');
    await user.click(button('1-2.png', 'It is live'));

    const form = screen.getByRole('form', { name: '1-2.png' });
    expect(await within(form).findByRole('alert')).toHaveTextContent('This is not a valid link');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(link('1-2.png')).toHaveValue('nonsense');
  });

  it.each([
    [404, 'This file is not waiting for an answer', /not waiting/],
    [409, 'This post changed or was already answered.', /already answered/],
    [429, 'Too many. Wait a few minutes', /Wait a few minutes/],
    [500, 'Internal server error', /Internal server error/],
  ])('explains a %s and loads the deviation again', async (status, message, shown) => {
    api.confirmLive.mockRejectedValue(httpError(status, message));
    const { user } = await check();
    const before = api.list.mock.calls.length;

    await user.type(link('1-1.png'), LINK);
    await user.click(screen.getByRole('button', { name: 'It is live' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: expect.stringMatching(shown) })
      )
    );
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(before));
  });

  it('warns that deleting it may delete the only original', async () => {
    addPost('1', {}, ['unknown']);
    const { user } = await open();

    await choose(user, '1', 'Delete');
    expect(screen.getByText(/the only original/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete the original anyway' }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('1', { mayBeLive: true }));
  });
});
