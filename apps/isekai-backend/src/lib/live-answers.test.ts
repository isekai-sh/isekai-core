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

const db = vi.hoisted(() => ({
  deviation: {
    findFirst: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  deviationFile: { updateMany: vi.fn() },
  user: { findUnique: vi.fn(async () => ({ postingPausedAt: null })) },
  $transaction: vi.fn(),
}));
const queue = vi.hoisted(() => ({ publishDeviationNow: vi.fn(), cleanup: vi.fn() }));

vi.mock('../db/index.js', () => ({ prisma: db }));
vi.mock('../queues/deviation-publisher.js', () => ({
  publishDeviationNow: queue.publishDeviationNow,
}));
vi.mock('../queues/storage-cleanup.js', () => ({ queueStorageCleanup: queue.cleanup }));
vi.mock('./deviation-files.js', () => ({ serializeDeviationFiles: (files: unknown) => files }));
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { confirmLive, publishAgain } from './live-answers.js';

const LINK = 'https://www.deviantart.com/artist/art/Picture-123';
const startedAt = new Date('2030-01-01T10:00:00Z');

/** The one post in the database, changed by the code under test. */
let post: any;

function setPost(fields: object = {}, states: string[] = ['unknown']) {
  const now = new Date();
  post = {
    id: 'post',
    userId: 'artist',
    status: 'failed',
    uploadMode: states.length > 1 ? 'multiple' : 'single',
    stashItemId: '900',
    automationId: null,
    executionLockId: null,
    createdAt: now,
    updatedAt: now,
    files: states.map((publishState, index) => ({
      id: `file-${index + 1}`,
      sortOrder: index,
      createdAt: now,
      publishState,
      publishStartedAt: publishState === 'unknown' ? startedAt : null,
      stashItemId: '900',
      daDeviationId: null,
      daUrl: publishState === 'published' ? 'https://www.deviantart.com/artist/art/First-1' : null,
    })),
    ...fields,
  };
}

const snapshot = () => ({ ...post, files: post.files.map((file: object) => ({ ...file })) });

describe("the artist's answer about a post that may already be live", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setPost();
    db.$transaction.mockImplementation((work: any) => work(db));
    db.deviation.findFirst.mockResolvedValue(null);
    db.deviation.findUniqueOrThrow.mockImplementation(async () => snapshot());
    const updatePost = async ({ data }: any) => {
      Object.assign(post, data);
      return { ...snapshot(), count: 1 };
    };
    db.deviation.update.mockImplementation(updatePost);
    db.deviation.updateMany.mockImplementation(updatePost);
    db.deviationFile.updateMany.mockImplementation(async ({ where, data }: any) => {
      const file = post.files.find((row: any) => row.id === where.id);
      if (!where.publishState.in.includes(file.publishState)) return { count: 0 };
      Object.assign(file, data);
      return { count: 1 };
    });
  });

  it('"It is live" saves the post with its link and sends nothing', async () => {
    const result = await confirmLive(snapshot(), `${LINK}/?utm=x#comments`, undefined);

    expect(result).toMatchObject({
      status: 'published',
      mayBeLive: false,
      deviationUrl: LINK,
      publishedAt: startedAt.toISOString(),
      errorMessage: null,
      files: [{ publishState: 'published', daUrl: LINK }],
    });
    expect(queue.cleanup).toHaveBeenCalledWith('post', 'artist');
    expect(queue.publishDeviationNow).not.toHaveBeenCalled();
  });

  it('"It is live" keeps a post with unsent files for a retry, with its originals', async () => {
    setPost({}, ['published', 'unknown', 'pending']);

    const result = await confirmLive(snapshot(), LINK, undefined);

    expect(result).toMatchObject({
      status: 'failed',
      mayBeLive: false,
      errorMessage: '2 of 3 files are live. Retry to publish the rest.',
    });
    expect(queue.cleanup).not.toHaveBeenCalled();
  });

  it.each([
    'not a link',
    'https://example.com/artist/art/Picture-123',
    'https://www.deviantart.com.example.com/artist/art/Picture-123',
    'https://www.deviantart.com/artist',
    'https://www.deviantart.com/stash/0abc',
    'javascript:alert(1)//www.deviantart.com/a/art/b-1',
  ])('"It is live" refuses the link %s', async (link) => {
    await expect(confirmLive(snapshot(), link, undefined)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(post.files[0].publishState).toBe('unknown');
  });

  it('"It is live" refuses a link that belongs to another post', async () => {
    db.deviation.findFirst.mockResolvedValue({ title: 'Other' });

    await expect(confirmLive(snapshot(), LINK, undefined)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('Other'),
    });
  });

  it('"Publish again" queues the post for a new upload', async () => {
    const result = await publishAgain(snapshot(), undefined);

    expect(result).toMatchObject({
      status: 'publishing',
      mayBeLive: false,
      retryCount: 0,
      files: [{ publishState: 'pending', stashItemId: null, publishStartedAt: null }],
    });
    expect(queue.publishDeviationNow).toHaveBeenCalledOnce();
  });

  it('needs the file when several are uncertain, and waits for all answers', async () => {
    setPost({}, ['unknown', 'unknown']);

    await expect(publishAgain(snapshot(), undefined)).rejects.toMatchObject({ statusCode: 400 });
    await expect(publishAgain(snapshot(), 'other')).rejects.toMatchObject({ statusCode: 404 });
    expect(await publishAgain(snapshot(), 'file-1')).toMatchObject({
      status: 'failed',
      mayBeLive: true,
    });
    expect(queue.publishDeviationNow).not.toHaveBeenCalled();

    await publishAgain(snapshot(), 'file-2');
    expect(queue.publishDeviationNow).toHaveBeenCalledOnce();
  });

  it.each([
    ['is still being checked', { status: 'scheduled' }, ['unknown']],
    ['is being published', { status: 'publishing' }, ['started']],
    ['has nothing to answer', {}, ['failed']],
  ])('is refused when the post %s', async (_name, fields, states) => {
    setPost(fields, states);

    await expect(publishAgain(snapshot(), undefined)).rejects.toMatchObject({ statusCode: 409 });
    await expect(confirmLive(snapshot(), LINK, undefined)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('accepts only the first of two answers', async () => {
    const seen = snapshot();
    await confirmLive(seen, LINK, undefined);

    await expect(publishAgain(seen, undefined)).rejects.toMatchObject({ statusCode: 409 });
    expect(queue.publishDeviationNow).not.toHaveBeenCalled();
  });
});
