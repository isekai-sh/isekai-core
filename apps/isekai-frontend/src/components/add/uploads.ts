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

import { create } from 'zustand';
import type { PostDetail } from '@isekai/shared/api';
import { posts } from '@/lib/api/posts';
import { uploads, type UploadTarget } from '@/lib/api/uploads';
import { sizeOf, uploadType, whyNotUsable, type MediaSize } from '@/lib/image';
import { ApiError, errorText } from '@/lib/request';

/**
 * Uploads, apart from any page or window, so that they go on while the person does something else.
 * Files are sent as soon as they are chosen. Posts are made from them when Add is pressed.
 */

/** Of each kind, so that slow transfers do not keep finished ones from becoming posts */
const AT_ONCE = 3;
const MAX_TITLE = 50;

export type Destination = 'ready' | 'review' | 'schedule' | 'publish';

const DAMAGED = 'It is damaged and cannot be opened.';

/** What the person wants to become of the chosen files. */
export interface Plan {
  /** `name`: each has the name of its file. Otherwise this text, with a number if there are more. */
  title: { type: 'name' } | { type: 'same'; text: string };
  tags: string[];
  folderIds: string[];
  description: string;
  isOnePost: boolean;
  then: Destination;
}

export interface UploadFile {
  id: string;
  name: string;
  isVideo: boolean;
  /** Address of the picture in this browser */
  preview: string;
  /** `sent`: in the storage, but not part of a post */
  state: 'waiting' | 'sending' | 'sent' | 'adding' | 'added' | 'failed';
  /** From 0 to 1 */
  progress: number;
  error: string | null;
}

export interface Upload {
  /** Also the `uploadId` of its posts */
  id: string;
  files: UploadFile[];
  refused: { name: string; short: string; text: string }[];
  /** Null until Add is pressed */
  plan: Plan | null;
  /** Nothing is going on any more. Some files can have failed. */
  isOver: boolean;
  isCancelled: boolean;
  /** Posts that have at least one file */
  postIds: string[];
}

interface Uploads {
  /** The files in the open window */
  chosen: Upload | null;
  /** After Add, oldest first */
  running: Upload[];
}

export const useUploads = create<Uploads>(() => ({ chosen: null, running: [] }));

/** What the screen does not show. */
interface Hidden {
  file: File;
  type: string;
  size: Promise<MediaSize | null> | null;
  target: UploadTarget | null;
  postId: string | null;
  /** The server did not answer, so there may be a post already */
  mayHavePost: boolean;
  transfer: AbortController | null;
  /** Counts up with every file that is added */
  place: number;
}
let lastPlace = 0;
const hidden = new Map<string, Hidden>();
/** Files that are being worked on, by id */
const active = new Map<string, 'transfer' | 'attach'>();

const all = (): Upload[] => {
  const { chosen, running } = useUploads.getState();
  return chosen ? [...running, chosen] : running;
};
const findUpload = (id: string) => all().find((upload) => upload.id === id);

function update(id: string, change: (upload: Upload) => Upload): void {
  useUploads.setState(({ chosen, running }) => ({
    chosen: chosen?.id === id ? change(chosen) : chosen,
    running: running.map((upload) => (upload.id === id ? change(upload) : upload)),
  }));
}
const updateFile = (uploadId: string, fileId: string, changes: Partial<UploadFile>) =>
  update(uploadId, (upload) => ({
    ...upload,
    files: upload.files.map((file) => (file.id === fileId ? { ...file, ...changes } : file)),
  }));

/** crypto.randomUUID only exists on https and localhost, and many servers at home have neither. */
function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const isGone = (uploadId: string, fileId: string) => {
  const upload = findUpload(uploadId);
  return !upload || upload.isCancelled || !upload.files.some(({ id }) => id === fileId);
};

function forget(files: UploadFile[]): void {
  for (const { id, preview } of files) {
    hidden.get(id)?.transfer?.abort();
    hidden.delete(id);
    URL.revokeObjectURL(preview);
  }
}

/** Title of one post, never longer than DeviantArt allows. */
export function titleFor(plan: Plan, name: string, index: number, count: number): string {
  if (plan.title.type === 'same' && plan.title.text.trim()) {
    const number = plan.isOnePost || count === 1 ? '' : ` ${index + 1}`;
    return (
      plan.title.text
        .trim()
        .slice(0, MAX_TITLE - number.length)
        .trimEnd() + number
    );
  }
  const fromFile = name.replace(/\.[^.]+$/, '').trim();
  return fromFile.slice(0, MAX_TITLE).trimEnd() || 'Untitled';
}

// --- What the window and the bar do

/** Adds files to the open window and starts to send them. */
export function chooseFiles(files: File[]): void {
  if (files.length === 0) return;
  const before = useUploads.getState().chosen ?? {
    id: newId(),
    files: [],
    refused: [],
    plan: null,
    isOver: false,
    isCancelled: false,
    postIds: [],
  };
  const known = new Set(
    before.files.map(({ id }) => {
      const { name, size, lastModified } = hidden.get(id)!.file;
      return [name, size, lastModified].join('/');
    })
  );
  const usable: UploadFile[] = [];
  const refused: Upload['refused'] = [];
  for (const file of files) {
    const reason = whyNotUsable(file);
    const key = [file.name, file.size, file.lastModified].join('/');
    if (reason || known.has(key)) {
      refused.push({
        name: file.name,
        ...(reason ?? { short: 'already chosen', text: 'It is already chosen.' }),
      });
      continue;
    }
    known.add(key);
    const id = newId();
    const type = uploadType(file)!;
    hidden.set(id, {
      file,
      type,
      size: null,
      target: null,
      postId: null,
      mayHavePost: false,
      transfer: null,
      place: 0,
    });
    usable.push({
      id,
      name: file.name,
      isVideo: type.startsWith('video/'),
      preview: URL.createObjectURL(file),
      state: 'waiting',
      progress: 0,
      error: null,
    });
  }
  useUploads.setState({
    chosen: {
      ...before,
      files: [...before.files, ...usable],
      refused: [...before.refused, ...refused],
    },
  });
  pump();
}

export function removeChosen(fileId: string): void {
  const { chosen } = useUploads.getState();
  if (!chosen) return;
  forget(chosen.files.filter(({ id }) => id === fileId));
  const files = chosen.files.filter(({ id }) => id !== fileId);
  const isEmpty = files.length === 0 && chosen.refused.length === 0;
  useUploads.setState({ chosen: isEmpty ? null : { ...chosen, files } });
}

/** Closes the window without adding anything. */
export function discardChosen(): void {
  const { chosen } = useUploads.getState();
  if (chosen) forget(chosen.files);
  useUploads.setState({ chosen: null });
}

/** Add was pressed: from here on the upload goes on by itself. */
export function addChosen(plan: Plan): void {
  const { chosen, running } = useUploads.getState();
  if (!chosen || chosen.files.length === 0) return;
  // What failed while the window was open gets another try
  const files = chosen.files.map((file) =>
    file.state === 'failed' ? { ...file, state: 'waiting' as const, error: null } : file
  );
  useUploads.setState({ chosen: null, running: [...running, { ...chosen, files, plan }] });
  pump();
}

/** Tries the failed files again, each for the same post as before. */
export function retryFailed(uploadId: string): void {
  update(uploadId, (upload) => ({
    ...upload,
    isOver: false,
    files: upload.files.map((file) =>
      file.state === 'failed'
        ? { ...file, state: hidden.get(file.id)?.target ? 'sent' : 'waiting', error: null }
        : file
    ),
  }));
  pump();
}

/** Stops the transfers. What was added stays. */
export function cancelUpload(uploadId: string): void {
  const upload = findUpload(uploadId);
  if (!upload) return;
  update(uploadId, (before) => ({ ...before, isCancelled: true }));
  for (const { id } of upload.files) hidden.get(id)?.transfer?.abort();
  finishIfOver(uploadId);
}

/** Takes an upload off the screen, and with it posts that never got their file. */
export function closeUpload(uploadId: string): void {
  const upload = findUpload(uploadId);
  if (!upload) return;
  const empty = upload.files
    .map(({ id }) => hidden.get(id)?.postId)
    .filter((id): id is string => Boolean(id) && !upload.postIds.includes(id!));
  forget(upload.files);
  useUploads.setState(({ running }) => ({ running: running.filter(({ id }) => id !== uploadId) }));
  if (empty.length > 0) void posts.remove({ ids: [...new Set(empty)] }).catch(() => {});
}

/** Something would be lost if the page were closed now. */
export const isUploading = ({ chosen, running }: Uploads) =>
  Boolean(chosen?.files.length) || running.some(({ isOver }) => !isOver);

// --- The work

interface Job {
  upload: Upload;
  file: UploadFile;
  kind: 'transfer' | 'attach';
}

/** The next file to do something with, in the order of the files. */
function nextJob(): Job | null {
  const isFree = (kind: Job['kind']) =>
    [...active.values()].filter((other) => other === kind).length < AT_ONCE;
  const canTransfer = isFree('transfer');
  const canAttach = isFree('attach');
  for (const upload of all()) {
    if (upload.isCancelled) continue;
    for (const file of upload.files) {
      if (active.has(file.id)) continue;
      if (canTransfer && file.state === 'waiting') return { upload, file, kind: 'transfer' };
      if (canAttach && file.state === 'sent' && upload.plan) {
        // In the order of the files, or a series would go out as 3, 1, 2
        const earlier = upload.files.slice(0, upload.files.indexOf(file));
        const isItsTurn = earlier.every(({ state }) => state === 'added' || state === 'failed');
        if (isItsTurn) return { upload, file, kind: 'attach' };
      }
    }
  }
  return null;
}

function pump(): void {
  for (let job = nextJob(); job; job = nextJob()) start(job);
}

function start({ upload, file, kind }: Job): void {
  active.set(file.id, kind);
  const work = kind === 'transfer' ? transfer : attach;
  void work(upload.id, file.id)
    .catch((error) => {
      if (!isGone(upload.id, file.id)) {
        updateFile(upload.id, file.id, { state: 'failed', error: errorText(error) });
      }
    })
    .finally(() => {
      active.delete(file.id);
      finishIfOver(upload.id);
      pump();
    });
}

/** Before Add it leaves the list, like a file of a wrong type. Afterwards `attach` reports it. */
function refuseDamaged(uploadId: string, fileId: string): void {
  const upload = findUpload(uploadId);
  const file = upload?.files.find(({ id }) => id === fileId);
  if (!upload || !file || upload.plan) return;
  forget([file]);
  update(uploadId, (before) => ({
    ...before,
    files: before.files.filter(({ id }) => id !== fileId),
    refused: [...before.refused, { name: file.name, short: 'damaged', text: DAMAGED }],
  }));
}

async function transfer(uploadId: string, fileId: string): Promise<void> {
  const own = hidden.get(fileId)!;
  const { preview } = findUpload(uploadId)!.files.find(({ id }) => id === fileId)!;
  own.transfer = new AbortController();
  updateFile(uploadId, fileId, { state: 'sending', progress: 0 });
  own.size ??= sizeOf(preview, own.type);
  void own.size.then((size) => size === null && refuseDamaged(uploadId, fileId));
  const target = await uploads.start({
    filename: own.file.name,
    contentType: own.type,
    fileSize: own.file.size,
  });
  let shown = 0;
  await uploads.send(target.uploadUrl, own.file, own.type, {
    signal: own.transfer.signal,
    onProgress: (done) => {
      // In steps, as every one renders the list
      if (done - shown < 0.05 && done < 1) return;
      shown = done;
      updateFile(uploadId, fileId, { progress: done });
    },
  });
  own.target = target;
  updateFile(uploadId, fileId, { state: 'sent', progress: 1 });
}

/** The request may have worked although it failed. */
const isUncertain = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status === 408 || error.status >= 500);

/** After an answer that got lost: the post without a file that was made then. */
async function findLostPost(uploadId: string, title: string): Promise<string | null> {
  const claimed = new Set([...hidden.values()].map(({ postId }) => postId));
  let cursor: string | undefined;
  do {
    const page = await posts.list({ upload: uploadId, limit: 100, cursor });
    const lost = page.items.find(
      (post) => post.files === 0 && post.title === title && !claimed.has(post.id)
    );
    if (lost) return lost.id;
    cursor = page.next ?? undefined;
  } while (cursor);
  return null;
}

async function createPost(upload: Upload, fileId: string, sharing: Hidden[]): Promise<string> {
  const plan = upload.plan!;
  const index = upload.files.findIndex(({ id }) => id === fileId);
  const named = plan.isOnePost ? upload.files[0] : upload.files[index];
  const title = titleFor(plan, named.name, index, upload.files.length);
  if (sharing.some(({ mayHavePost }) => mayHavePost)) {
    const lost = await findLostPost(upload.id, title);
    for (const one of sharing) one.mayHavePost = false;
    if (lost) return lost;
  }
  let post: PostDetail;
  try {
    post = await posts.create({
      title,
      tags: plan.tags,
      folderIds: plan.folderIds,
      description: plan.description,
      destination: plan.then === 'review' ? 'review' : 'ready',
      uploadId: upload.id,
    });
  } catch (error) {
    for (const one of sharing) one.mayHavePost = isUncertain(error);
    throw error;
  }
  return post.id;
}

async function attach(uploadId: string, fileId: string): Promise<void> {
  const own = hidden.get(fileId)!;
  const upload = findUpload(uploadId)!;
  updateFile(uploadId, fileId, { state: 'adding' });
  const size = await own.size;
  if (size === null) {
    updateFile(uploadId, fileId, { state: 'failed', error: DAMAGED });
    return;
  }
  const sharing = upload.plan!.isOnePost ? upload.files.map(({ id }) => hidden.get(id)!) : [own];
  const postId =
    sharing.find((one) => one.postId)?.postId ?? (await createPost(upload, fileId, sharing));
  for (const one of sharing) one.postId = postId;
  // Cancelled meanwhile: finishIfOver removes the empty post
  if (isGone(uploadId, fileId)) return;

  const target = own.target!;
  try {
    await uploads.complete({
      fileId: target.fileId,
      deviationId: postId,
      storageKey: target.storageKey,
      originalFilename: own.file.name,
      mimeType: own.type,
      fileSize: own.file.size,
      ...size,
    });
  } catch (error) {
    // It is safe to repeat, unless the server refused this transfer: then the file is sent again
    if (!isUncertain(error)) own.target = null;
    if (error instanceof ApiError && error.status === 404) {
      for (const one of sharing) one.postId = null;
    }
    throw error;
  }
  own.place = ++lastPlace;
  update(uploadId, (before) => ({
    ...before,
    postIds: [...new Set([...before.postIds, postId])],
    files: before.files.map((file) => (file.id === fileId ? { ...file, state: 'added' } : file)),
  }));
}

/** A file that was added by a second try comes after the others, so put them in order. */
async function restoreOrder(upload: Upload): Promise<void> {
  if (!upload.plan!.isOnePost) return;
  const added = upload.files
    .filter(({ state }) => state === 'added')
    .map(({ id }) => hidden.get(id)!);
  if (added.every(({ place }, index) => index === 0 || place > added[index - 1].place)) return;
  await posts.reorderFiles(
    upload.postIds[0],
    added.map(({ target }) => target!.fileId)
  );
}

function finishIfOver(uploadId: string): void {
  const upload = findUpload(uploadId);
  if (!upload?.plan || upload.isOver) return;
  if (upload.files.some(({ id }) => active.has(id))) return;
  const isDone = upload.files.every(({ state }) => state === 'added' || state === 'failed');
  if (!upload.isCancelled && !isDone) return;
  void restoreOrder(upload).catch(() => {});
  update(uploadId, (before) => ({ ...before, isOver: true }));
}
