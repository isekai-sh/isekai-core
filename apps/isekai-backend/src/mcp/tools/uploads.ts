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

/**
 * Uploads by agents. The files go straight to the storage with links that work for some minutes.
 * What a link can write to is never the file of a post: `finish_upload` copies each file to a key
 * without a link, so a picture cannot be swapped after somebody has looked at it. The draft is made
 * there too, complete, so no automation takes one that still waits for its files.
 */

import { randomUUID } from 'crypto';
import { abandonUpload, reserveUpload } from '@isekai/shared/storage';
import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import type { AgentRequest, Prisma } from '../../db/index.js';
import { afterCommit } from '../../lib/after-commit.js';
import { assertStillAllowed, type AgentCall } from '../../lib/agent-access.js';
import { findAgentRequest, isExpired, isRepeatedRequest } from '../../lib/agent-requests.js';
import {
  assertUploaded,
  attachUpload,
  UPLOAD_HOLD_MS,
  type Upload,
} from '../../lib/attach-upload.js';
import type { PostChanges } from '../../lib/edit-post.js';
import {
  ALLOWED_MIME_TYPES,
  copyStoredObject,
  generateStorageKey,
  getPresignedUploadUrl,
  MAX_FILE_SIZE,
} from '../../lib/upload-service.js';
import { AppError } from '../../middleware/error.js';
import { queueThumbnailGenerationNonFatal } from '../../queues/thumbnails.js';
import { idInput, plainText } from '../text.js';
import { formatTime } from '../time.js';
import { writeTool } from '../tool.js';
import { postFields, toChanges } from './edit.js';
import { requestIdInput } from './publish.js';

const MAX_FILES = 20;
const LINK_MS = 30 * 60 * 1000;
const MANY_FILES = { timeout: 60_000 };

interface UploadDetails {
  files: { name: string; type: string; bytes: number; storageKey: string }[];
  post: PostChanges;
}
const detailsOf = (request: AgentRequest) => request.details as unknown as UploadDetails;

/** What was asked, without the keys that Isekai chose. */
const asked = (userId: string, { files, post }: UploadDetails) =>
  JSON.stringify([
    userId,
    files.map(({ name, type, bytes }) => [name, type, bytes]),
    Object.entries(post)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);

async function findUpload(call: AgentCall, requestId: string): Promise<AgentRequest | null> {
  const request = await findAgentRequest(call.agent.keyId, requestId);
  if (!request) return null;
  if (request.kind !== 'upload') {
    throw new AppError(409, 'This request_id was used for something else. Use a new one.');
  }
  call.requireAccount(request.userId);
  return request;
}

function assertOpen(request: AgentRequest) {
  if (request.state !== 'waiting' || isExpired(request)) {
    throw new AppError(409, 'This upload has expired or was cancelled. Start a new one.');
  }
}

/** The upload with new links, or the draft if it is finished. */
async function describe(request: AgentRequest) {
  if (request.state === 'done') {
    return { request_id: request.requestId, state: 'done', post_id: request.postIds[0] };
  }
  assertOpen(request);
  const links = await Promise.all(
    detailsOf(request).files.map(({ storageKey, type, bytes }) =>
      getPresignedUploadUrl(storageKey, type, bytes, LINK_MS / 1000)
    )
  );
  return {
    request_id: request.requestId,
    state: 'waiting_for_files',
    links_expire_at: formatTime(new Date(Date.now() + LINK_MS)),
    files: detailsOf(request).files.map(({ name, type }, index) => ({
      number: index + 1,
      name,
      method: 'PUT',
      headers: { 'Content-Type': type },
      url: links[index],
    })),
    next: 'Send the bytes of each file to its url with this method and header, then call finish_upload. The same call again gives new links.',
  };
}

export const startUpload = writeTool({
  name: 'start_upload',
  title: 'Start an upload',
  description: `Prepare a new draft from files on your side. Returns a link for each file that works for 30 minutes. The draft appears with finish_upload. Up to ${MAX_FILES} files of ${MAX_FILE_SIZE / 1024 / 1024} MB. Never use this to post something again that may already be live.`,
  permission: 'edit',
  destructive: false,
  idempotent: true,
  input: {
    request_id: requestIdInput,
    account_id: idInput.describe('From list_accounts'),
    files: z
      .array(
        z.strictObject({
          name: plainText(200).trim().min(1),
          type: z.enum(ALLOWED_MIME_TYPES as unknown as [string, ...string[]]),
          bytes: z.int().min(1).max(MAX_FILE_SIZE).describe('Exact size'),
        })
      )
      .min(1)
      .max(MAX_FILES)
      .describe('The files in order'),
    one_post_per_file: z
      .boolean()
      .default(false)
      .describe('Publish each file as its own post. Otherwise only the first file is sent'),
    ...postFields,
    title: plainText(200).trim().min(1).describe('Title of the post'),
  },
  async run({ request_id, account_id, files, one_post_per_file, ...fields }, call) {
    call.requireAccount(account_id);
    const details: UploadDetails = {
      files: files.map((file) => ({
        ...file,
        storageKey: generateStorageKey(account_id, file.name),
      })),
      post: { ...toChanges(fields), uploadMode: one_post_per_file ? 'multiple' : 'single' },
    };
    const again = (request: AgentRequest) => {
      if (asked(request.userId, detailsOf(request)) !== asked(account_id, details)) {
        throw new AppError(409, 'This request_id was used for something else. Use a new one.');
      }
      return describe(request);
    };

    const earlier = await findUpload(call, request_id);
    if (earlier) return again(earlier);
    try {
      const request = await prisma.$transaction(async (tx) => {
        const { keyId } = call.agent;
        await assertStillAllowed(tx, keyId, { permission: 'edit', accountId: account_id });
        // Links stop before the storage deletes what they wrote
        for (const { storageKey } of details.files) {
          await reserveUpload(tx, storageKey, UPLOAD_HOLD_MS);
        }
        return tx.agentRequest.create({
          data: {
            keyId,
            userId: account_id,
            requestId: request_id,
            kind: 'upload',
            details: details as unknown as Prisma.InputJsonObject,
            expiresAt: new Date(Date.now() + UPLOAD_HOLD_MS - LINK_MS),
          },
        });
      });
      call.done(account_id);
      return await describe(request);
    } catch (error) {
      if (!isRepeatedRequest(error)) throw error;
      return again((await findUpload(call, request_id))!);
    }
  },
});

/** Copy the files away from the keys that have links. Nothing is kept if one is missing. */
async function takeFiles(userId: string, { files }: UploadDetails): Promise<Upload[]> {
  const missing: string[] = [];
  for (const [index, { storageKey, type, bytes, name }] of files.entries()) {
    try {
      await assertUploaded(storageKey, type, bytes);
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode >= 500) throw error;
      missing.push(`File ${index + 1} (${name}): ${error.message}`);
    }
  }
  if (missing.length > 0) {
    throw new AppError(
      409,
      `${missing.join(' ')} Call start_upload again with the same arguments for new links.`
    );
  }

  const taken: Upload[] = [];
  try {
    for (const { storageKey, type, bytes, name } of files) {
      const copy = generateStorageKey(userId, name);
      await reserveUpload(prisma, copy, UPLOAD_HOLD_MS);
      taken.push({
        fileId: randomUUID(),
        storageKey: copy,
        originalFilename: name,
        mimeType: type,
        fileSize: bytes,
      });
      await copyStoredObject(storageKey, copy);
      // The link may have been used again since the check above
      await assertUploaded(copy, type, bytes);
    }
  } catch (error) {
    await letGo(taken);
    throw error;
  }
  return taken;
}

const letGo = (taken: Upload[]) =>
  afterCommit('delete the copies of an upload', async () => {
    for (const { storageKey } of taken) await abandonUpload(prisma, storageKey);
  });

export const finishUpload = writeTool({
  name: 'finish_upload',
  title: 'Finish an upload',
  description:
    'Check that the files of start_upload arrived and make the draft. It waits for a person to look at it, but automations may publish drafts that nobody looked at.',
  permission: 'edit',
  destructive: false,
  idempotent: true,
  input: { request_id: idInput.describe('The id you gave to start_upload') },
  async run({ request_id }, call) {
    const request = await findUpload(call, request_id);
    if (!request) throw new AppError(404, 'This key started no upload with that id.');
    const answer = (postId: string, isRepeated = false) => {
      call.done(request.userId, [postId]);
      return {
        request_id,
        state: 'done',
        post_id: postId,
        was_finished_before: isRepeated || undefined,
      };
    };
    if (request.state === 'done') return answer(request.postIds[0], true);
    assertOpen(request);

    const details = detailsOf(request);
    const taken = await takeFiles(request.userId, details);
    let result: { postId: string; fileIds: string[] } | { finishedBefore: string };
    try {
      result = await prisma.$transaction(async (tx) => {
        const { keyId } = call.agent;
        await assertStillAllowed(tx, keyId, { permission: 'edit', accountId: request.userId });
        await tx.$queryRaw`SELECT "id" FROM "agent_requests" WHERE "id" = ${request.id} FOR UPDATE`;
        const current = await tx.agentRequest.findUniqueOrThrow({ where: { id: request.id } });
        if (current.state === 'done') return { finishedBefore: current.postIds[0] };
        assertOpen(current);

        const post = await tx.deviation.create({
          data: {
            ...details.post,
            title: details.post.title!,
            userId: request.userId,
            ingestSource: 'direct_to_draft',
            curationStatus: 'uncurated',
          },
          include: { files: true },
        });
        for (const upload of taken) post.files.push(await attachUpload(tx, post, upload));
        await tx.agentRequest.update({
          where: { id: request.id },
          data: { state: 'done', decidedAt: new Date(), postIds: [post.id] },
        });
        const pictures = post.files.filter((file) => file.thumbnailStatus === 'pending');
        return { postId: post.id, fileIds: pictures.map((file) => file.id) };
      }, MANY_FILES);
    } catch (error) {
      await letGo(taken);
      throw error;
    }

    if ('finishedBefore' in result) {
      await letGo(taken);
      return answer(result.finishedBefore, true);
    }
    for (const fileId of result.fileIds) await queueThumbnailGenerationNonFatal(fileId);
    return answer(result.postId);
  },
});
