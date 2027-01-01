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

import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { generateThumbnailStorageKey, THUMBNAIL_VERSION, THUMBNAIL_WIDTHS } from './keys.js';

/**
 * The only way stored objects are deleted.
 *
 * The rows in `storage_deletions` are written in the transaction that removes the records,
 * and the publisher deletes the objects after it has committed. So a failure can leave an
 * object too long in storage, but never a record without its image.
 */

type Tx = Prisma.TransactionClient;

/** Postgres limits the parameters of a statement, and a member can have thousands of files. */
const BATCH_SIZE = 1000;

function inBatches<T>(items: T[]): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    batches.push(items.slice(start, start + BATCH_SIZE));
  }
  return batches;
}

interface StoredFile {
  storageKey: string;
  variants: { storageKey: string }[];
}

/** All objects of a file, including thumbnails that were uploaded but never recorded. */
function storedKeys(file: StoredFile): string[] {
  return [
    file.storageKey,
    ...file.variants.map((variant) => variant.storageKey),
    ...THUMBNAIL_WIDTHS.map((width) =>
      generateThumbnailStorageKey(file.storageKey, width, THUMBNAIL_VERSION)
    ),
  ];
}

/**
 * Have objects deleted once the transaction commits. The publisher skips a key that a file
 * still uses, so keys that are shared or possibly in use can be passed.
 */
export async function queueStorageDeletions(tx: Tx, keys: string[]): Promise<void> {
  // Sorted, so that two transactions with the same keys cannot block each other
  for (const batch of inBatches([...new Set(keys)].sort())) {
    const ids = batch.map(() => randomUUID());
    // If a key is queued already, its row may be worked on right now. The changed time tells
    // the publisher to keep the row and look again, because the object can be a new one.
    await tx.$executeRaw`
      INSERT INTO "storage_deletions" ("id", "storage_key", "next_attempt_at", "created_at")
      SELECT item."id", item."key", CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
        CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
      FROM unnest(${ids}::text[], ${batch}::text[]) AS item("id", "key")
      ON CONFLICT ("storage_key") DO UPDATE
      SET "next_attempt_at" = "storage_deletions"."next_attempt_at" + interval '1 millisecond'
    `;
  }
}

/**
 * Remove files and have their objects deleted. Files that are already gone are ignored.
 *
 * @param keep an object of theirs that something else needs from now on
 */
export async function deleteFiles(tx: Tx, fileIds: string[], keep?: string): Promise<number> {
  let count = 0;
  for (const ids of inBatches([...new Set(fileIds)].sort())) {
    // Waits for a thumbnail that is being recorded, and stops new ones
    await tx.$queryRaw`
      SELECT "id" FROM "deviation_files" WHERE "id" = ANY(${ids}::text[]) ORDER BY "id" FOR UPDATE
    `;
    const files = await tx.deviationFile.findMany({
      where: { id: { in: ids } },
      select: { storageKey: true, variants: { select: { storageKey: true } } },
    });
    await queueStorageDeletions(
      tx,
      files.flatMap(storedKeys).filter((key) => key !== keep)
    );
    count += (await tx.deviationFile.deleteMany({ where: { id: { in: ids } } })).count;
  }
  return count;
}

/** Keep posts as they are until the transaction ends. Nothing can publish or change them. */
export async function lockPosts(tx: Tx, postIds: string[]): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "deviations" WHERE "id" = ANY(${postIds}::text[]) ORDER BY "id" FOR UPDATE
  `;
}

/**
 * Remove the posts that match, with their files, and have the objects deleted. The condition
 * is checked again once the posts are locked, so it can hold whatever must still be true.
 */
export async function deletePosts(
  tx: Tx,
  where: Prisma.DeviationWhereInput
): Promise<{ postIds: string[]; files: number }> {
  const found = await tx.deviation.findMany({ where, select: { id: true } });
  const postIds: string[] = [];
  let files = 0;

  for (const batch of inBatches(found.map((post) => post.id).sort())) {
    await lockPosts(tx, batch);
    const locked = await tx.deviation.findMany({
      where: { AND: [{ id: { in: batch } }, where] },
      select: { id: true, thumbnailKey: true, files: { select: { id: true } } },
    });
    const ids = locked.map((post) => post.id);
    files += await deleteFiles(
      tx,
      locked.flatMap((post) => post.files.map((file) => file.id))
    );
    // The picture that stayed when the files of a published post were removed
    await queueStorageDeletions(
      tx,
      locked.flatMap((post) => post.thumbnailKey ?? [])
    );
    await tx.deviation.deleteMany({ where: { id: { in: ids } } });
    postIds.push(...ids);
  }
  return { postIds, files };
}

/**
 * Before an upload: have the object deleted after `holdMs`, unless `claimUpload` takes it
 * for a file first. So an upload that is never finished does not stay in storage.
 */
export async function reserveUpload(
  db: Pick<Tx, 'storageDeletion'>,
  storageKey: string,
  holdMs: number
): Promise<void> {
  await db.storageDeletion.create({
    data: { storageKey, nextAttemptAt: new Date(Date.now() + holdMs) },
  });
}

/**
 * Take a reserved upload, in the transaction that saves its file.
 *
 * @returns false if the key was never reserved, is used by a file, or its object may already
 * be deleted. The file must not be saved then.
 */
export async function claimUpload(tx: Tx, storageKey: string): Promise<boolean> {
  const claimed = await tx.storageDeletion.deleteMany({
    // The publisher counts a try before it deletes an object
    where: { storageKey, attempts: 0, nextAttemptAt: { gt: new Date() } },
  });
  return claimed.count > 0;
}

/** After a failed upload: delete its object now. Does nothing if a file was saved after all. */
export async function abandonUpload(
  db: Pick<Tx, 'storageDeletion'>,
  storageKey: string
): Promise<void> {
  await db.storageDeletion.updateMany({
    where: { storageKey, attempts: 0 },
    data: { nextAttemptAt: new Date() },
  });
}
