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

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@/test-helpers/test-utils';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notify } from '@/components/shared/notify';
import type { FakeAnswer, FakeRequest } from '@/fixtures/fake/server';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { useAddImages } from './add-images';
import { AddImagesButton } from './AddImagesButton';
import { AddImagesHost } from './AddImagesHost';
import { cancelUpload, closeUpload, discardChosen, useUploads } from './uploads';

vi.mock('@/components/shared/notify', () => ({ notify: vi.fn() }));

const image = (name: string, type = 'image/png', size = 1000) => {
  const file = new File([name], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
};
const images = (count: number) =>
  Array.from({ length: count }, (_, index) => image(`picture ${index + 1}.png`));

/** The storage. By default it takes every file. */
let storage: (transfer: FakeTransfer) => void;
const transfers: FakeTransfer[] = [];
class FakeTransfer {
  upload: { onprogress?: (event: { loaded: number; total: number }) => void } = {};
  status = 200;
  file!: File;
  headers: Record<string, string> = {};
  isStopped = false;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  open() {}
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(file: File) {
    this.file = file;
    transfers.push(this);
    storage(this);
  }
  abort() {
    this.isStopped = true;
    this.onabort?.();
  }
  answer(status: number) {
    this.status = status;
    queueMicrotask(() => this.onload?.());
  }
}
const sentNames = () => transfers.map(({ file }) => file.name);

function setUp() {
  const fake = signInToFakeApi('empty');
  const real = fake.api.handle;
  /** Answers instead of the server if it returns something */
  const rules: ((request: FakeRequest) => FakeAnswer | undefined)[] = [];
  fake.api.handle = (request) => {
    for (const rule of rules) {
      const answer = rule(request);
      if (answer) return answer;
    }
    return real(request);
  };
  const user = userEvent.setup({ applyAccept: false });
  const view = render(
    <>
      <AddImagesButton />
      <AddImagesHost />
    </>
  );
  const choose = async (files: File[]) => {
    await user.click(screen.getByRole('button', { name: 'Add images' }));
    fireEvent.change(await screen.findByLabelText('Choose images'), { target: { files } });
  };
  const creates = () => fake.sent.filter((r) => r.method === 'POST' && r.url === '/posts');
  return { ...fake, ...view, user, rules, choose, creates, real };
}
const broken = (message: string, status = 500): FakeAnswer => ({
  status,
  body: { error: message, message },
  delayMs: 0,
});

beforeEach(() => {
  vi.mocked(notify).mockClear();
  transfers.length = 0;
  storage = (transfer) => transfer.answer(200);
  vi.stubGlobal('XMLHttpRequest', FakeTransfer);
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 800;
      naturalHeight = 600;
      onload?: () => void;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
  );
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  cleanup();
  await act(async () => {
    discardChosen();
    for (const { id } of useUploads.getState().running) {
      cancelUpload(id);
      closeUpload(id);
    }
    useAddImages.setState({ isOpen: false });
  });
  vi.unstubAllGlobals();
});

describe('choosing', () => {
  it('leaves out what cannot be used, with the reason, and keeps the rest (FL7)', async () => {
    const { choose, user } = setUp();
    await choose([
      ...images(2),
      image('scan.bmp', 'image/bmp'),
      image('huge.png', 'image/png', 60 * 1024 * 1024),
    ]);
    expect(screen.getByText(/2 cannot be used: wrong type, too large/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'See which' }));
    expect(
      screen.getByText('scan.bmp: BMP is not supported. Save it as PNG or JPEG.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add 2 images' })).toBeEnabled();
  });

  it('sends at once, makes no post before Add, and a removed file is stopped', async () => {
    storage = () => {};
    const { choose, creates, user } = setUp();
    await choose(images(5));
    await waitFor(() => expect(transfers).toHaveLength(3));
    await user.click(screen.getByRole('button', { name: 'Remove picture 1.png' }));
    expect(transfers[0].isStopped).toBe(true);
    await waitFor(() => expect(transfers).toHaveLength(4));
    expect(screen.getByRole('button', { name: 'Add 4 images' })).toBeInTheDocument();
    expect(creates()).toEqual([]);
  });

  it('files can be dropped anywhere', async () => {
    setUp();
    const drop = { dataTransfer: { types: ['Files'], files: images(2) } };
    fireEvent.dragOver(document.body, drop);
    expect(screen.getByText('Drop to add to mira')).toBeInTheDocument();
    fireEvent.drop(document.body, drop);
    expect(await screen.findByRole('button', { name: 'Add 2 images' })).toBeInTheDocument();
  });

  it('a picture of the page that is dragged is not a new image', () => {
    setUp();
    const drag = { dataTransfer: { types: ['Files'], files: images(1) } };
    fireEvent.dragStart(document.body, drag);
    fireEvent.dragOver(document.body, drag);
    fireEvent.drop(document.body, drag);
    expect(useAddImages.getState().isOpen).toBe(false);
  });

  it('asks before chosen files are lost, and then stops the transfers (H6)', async () => {
    storage = () => {};
    const { choose, user } = setUp();
    await choose(images(2));
    await waitFor(() => expect(transfers).toHaveLength(2));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Stay here' }));
    expect(transfers[0].isStopped).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Close without adding' }));
    expect(transfers.every(({ isStopped }) => isStopped)).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('adding', () => {
  it('makes a post of each file with the shared text, in Ready, and links to them', async () => {
    const { choose, user, data, creates, sent } = setUp();
    await choose([image(`${'long '.repeat(20)}.png`), image('Fox.jpeg', 'image/jpeg')]);
    await user.type(screen.getByRole('textbox', { name: 'Add a tag' }), 'forest{Enter}');
    await user.click(screen.getByRole('button', { name: 'Add a description' }));
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Add 2 images' }));

    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(data.posts).toHaveLength(2);
    expect(data.posts.every(({ title }) => title.length <= 50)).toBe(true);
    expect(data.posts.map(({ title }) => title)).toContain('Fox');
    expect(data.posts[0]).toMatchObject({ state: 'ready', tags: ['forest'], description: 'Hello' });
    const uploadId = creates()[0].body.uploadId;
    expect(creates()[1].body.uploadId).toBe(uploadId);
    expect(notify).toHaveBeenCalledWith('2 added to Ready', {
      link: { to: `/posts/ready?upload=${uploadId}&sort=oldest`, label: 'Show them' },
    });
    const complete = sent.find(({ url }) => url === '/uploads/complete')!;
    expect(complete.body).toMatchObject({ width: 800, height: 600 });
    expect(screen.queryByRole('region', { name: 'Upload' })).not.toBeInTheDocument();
  });

  it('numbers the same title within 50 characters', async () => {
    const { choose, user, data } = setUp();
    await choose(images(12));
    await user.click(screen.getByRole('radio', { name: 'The same title and a number' }));
    expect(screen.getByRole('button', { name: 'Add 12 images' })).toBeDisabled();
    expect(screen.getByText('Enter a title first.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Title of the posts'), 'a'.repeat(50));
    await user.click(screen.getByRole('button', { name: 'Add 12 images' }));
    await waitFor(() => expect(data.posts).toHaveLength(12));
    const titles = data.posts.map(({ title }) => title);
    expect(titles).toContain(`${'a'.repeat(48)} 1`);
    expect(titles).toContain(`${'a'.repeat(47)} 12`);
  });

  it('leaves out a damaged picture before it becomes a post', async () => {
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 800;
        naturalHeight = 600;
        onload?: () => void;
        onerror?: () => void;
        set src(url: string) {
          queueMicrotask(() => (url === 'blob:picture 2.png' ? this.onerror : this.onload)?.());
        }
      }
    );
    URL.createObjectURL = vi.fn((file) => `blob:${(file as File).name}`);
    const { choose, user, data } = setUp();
    await choose(images(3));
    expect(await screen.findByText(/1 cannot be used: damaged/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add 2 images' }));
    await waitFor(() => expect(data.posts).toHaveLength(2));
    expect(data.posts.map(({ title }) => title)).toEqual(['picture 1', 'picture 3']);
  });

  it('adds posts in the order of the files, also if a later file is sent faster', async () => {
    const { choose, user, data } = setUp();
    storage = (transfer) =>
      void setTimeout(() => transfer.answer(200), transfer.file.name === 'picture 1.png' ? 80 : 0);
    await choose(images(6));
    await user.click(screen.getByRole('button', { name: 'Add 6 images' }));
    await waitFor(() => expect(data.posts).toHaveLength(6));
    const byAge = [...data.posts].sort((a, b) => a.addedAt.localeCompare(b.addedAt));
    expect(byAge.map(({ title }) => title)).toEqual(
      [1, 2, 3, 4, 5, 6].map((number) => `picture ${number}`)
    );
  });

  it('puts all files in one post, in their order, also after a retry', async () => {
    const { choose, user, data, creates } = setUp();
    let isDown = true;
    storage = (transfer) =>
      transfer.answer(isDown && transfer.file.name === 'picture 2.png' ? 500 : 200);
    await choose(images(3));
    await user.click(screen.getByRole('checkbox', { name: 'All in one post' }));
    await user.click(screen.getByRole('button', { name: 'Add 1 post with 3 images' }));
    await screen.findByText('2 of 3 added', { exact: false });
    isDown = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(data.posts[0].fileList.map(({ name }) => name)).toEqual([
        'picture 1.png',
        'picture 2.png',
        'picture 3.png',
      ])
    );
    expect(creates()).toHaveLength(1);
    expect(data.posts).toHaveLength(1);
  });

  it('can send them to Review', async () => {
    const { choose, user, data } = setUp();
    await choose(images(1));
    await user.click(screen.getByRole('radio', { name: 'Review first' }));
    await user.click(screen.getByRole('button', { name: 'Add 1 image' }));
    await waitFor(() => expect(data.posts[0]?.state).toBe('review'));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith('1 added to Review', {
        link: { to: '/review', label: 'Show them' },
      })
    );
  });

  it('opens the schedule window with them', async () => {
    const { choose, user } = setUp();
    await choose(images(2));
    await user.click(screen.getByRole('radio', { name: 'Schedule...' }));
    await user.click(screen.getByRole('button', { name: 'Add 2 images, then schedule' }));
    expect(
      await screen.findByRole('dialog', { name: 'Schedule 2 posts for mira' })
    ).toBeInTheDocument();
  });

  it('asks once, with the account, before it publishes them', async () => {
    const { choose, user, data } = setUp();
    await choose(images(2));
    await user.click(screen.getByRole('radio', { name: 'Publish now' }));
    await user.click(screen.getByRole('button', { name: 'Add 2 images, then publish' }));
    const question = await screen.findByRole('alertdialog', { name: 'Publish 2 posts now?' });
    expect(data.posts.map(({ state }) => state)).toEqual(['ready', 'ready']);
    await user.click(within(question).getByRole('button', { name: 'Publish to mira' }));
    await waitFor(() =>
      expect(data.posts.map(({ state }) => state)).toEqual(['sending', 'sending'])
    );
  });

  it('does not offer Publish now while posting is paused', async () => {
    const { choose, data } = setUp();
    data.pausedSince = new Date().toISOString();
    await choose(images(1));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Publish now' })).toBeDisabled());
    expect(screen.getByText(/Posting is paused, so nothing can be published/)).toBeInTheDocument();
  });
});

describe('failures (H4)', () => {
  it('one bad file in five gives four posts, and its retry makes no double', async () => {
    const { choose, user, data, creates } = setUp();
    let isDown = true;
    storage = (transfer) =>
      transfer.answer(isDown && transfer.file.name === 'picture 3.png' ? 507 : 200);
    await choose(images(5));
    await user.click(screen.getByRole('button', { name: 'Add 5 images' }));

    await screen.findByText('4 of 5 added', { exact: false });
    expect(data.posts).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: 'See why' }));
    expect(
      screen.getByText('picture 3.png: The storage refused the file (error 507).')
    ).toBeInTheDocument();

    isDown = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(data.posts).toHaveLength(5));
    expect(creates()).toHaveLength(5);
    await waitFor(() =>
      expect(notify).toHaveBeenLastCalledWith('1 added to Ready', expect.anything())
    );
  });

  it('uses the same post when only the last step failed', async () => {
    const { choose, user, data, rules, creates } = setUp();
    let isDown = true;
    rules.push(({ url }) =>
      isDown && url === '/uploads/complete' ? broken('The disk is full') : undefined
    );
    await choose(images(1));
    await user.click(screen.getByRole('button', { name: 'Add 1 image' }));
    await screen.findByText('0 of 1 added', { exact: false });
    isDown = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(creates()).toHaveLength(1);
    expect(data.posts).toHaveLength(1);
    // The file was there already
    expect(sentNames()).toEqual(['picture 1.png']);
  });

  it('finds the post again when the answer about it got lost', async () => {
    const { choose, user, data, rules, real, creates } = setUp();
    let isLost = false;
    rules.push((request) => {
      if (request.method !== 'POST' || request.url !== '/posts' || isLost) return undefined;
      isLost = true;
      real(request);
      data.posts[0].files = 0;
      return broken('Isekai is not available right now.', 503);
    });
    await choose(images(1));
    await user.click(screen.getByRole('button', { name: 'Add 1 image' }));
    await screen.findByText('0 of 1 added', { exact: false });
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(creates()).toHaveLength(1);
    expect(data.posts).toHaveLength(1);
  });

  it('removes a post that never got its file when the bar is closed', async () => {
    const { choose, user, data, rules } = setUp();
    rules.push(({ url }) => (url === '/uploads/complete' ? broken('No') : undefined));
    await choose(images(1));
    await user.click(screen.getByRole('button', { name: 'Add 1 image' }));
    await screen.findByText('0 of 1 added', { exact: false });
    expect(data.posts).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(data.posts).toHaveLength(0));
  });
});

describe('while it runs (H6)', () => {
  it('Cancel stops the transfers and keeps what is done', async () => {
    storage = (transfer) => {
      if (transfers.length <= 2) transfer.answer(200);
    };
    const { choose, user, data } = setUp();
    await choose(images(8));
    await user.click(screen.getByRole('button', { name: 'Add 8 images' }));
    await screen.findByText('Adding 2 of 8');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith('Stopped. 2 added to Ready', expect.anything())
    );
    expect(transfers.slice(2).every(({ isStopped }) => isStopped)).toBe(true);
    expect(transfers).toHaveLength(5);
    expect(data.posts).toHaveLength(2);
    expect(screen.queryByRole('region', { name: 'Upload' })).not.toBeInTheDocument();
  });

  it('leaving the site asks first, but not any more when it is done', async () => {
    const waiting: FakeTransfer[] = [];
    storage = (transfer) => waiting.push(transfer);
    const { choose, user } = setUp();
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    await choose(images(1));
    await user.click(screen.getByRole('button', { name: 'Add 1 image' }));
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(leave()).toBe(true);
    waiting[0].answer(200);
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(leave()).toBe(false);
  });

  it('a second upload can be started meanwhile, and both end', async () => {
    const waiting: FakeTransfer[] = [];
    storage = (transfer) => waiting.push(transfer);
    const { choose, user, data, creates } = setUp();
    await choose([image('one.png')]);
    await user.click(screen.getByRole('button', { name: 'Add 1 image' }));
    await choose([image('two.png')]);
    await user.click(screen.getByRole('button', { name: 'Add 1 image' }));
    await waitFor(() => expect(waiting).toHaveLength(2));
    waiting.forEach((transfer) => transfer.answer(200));
    await waitFor(() => expect(data.posts).toHaveLength(2));
    const [one, two] = creates().map(({ body }) => body.uploadId);
    expect(one).not.toBe(two);
  });
});
