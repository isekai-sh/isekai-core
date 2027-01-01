import { isBeingPublished } from '@isekai/shared';
import { lockPosts } from '@isekai/shared/storage';
import type { Deviation, DeviationFile, Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { getPublicUrl } from './upload-service.js';

export interface FileVariantRecord {
  storageKey: string;
  [key: string]: unknown;
}

export interface FileWithVariants {
  id: string;
  storageKey: string;
  variants?: FileVariantRecord[];
  [key: string]: unknown;
}

/** Keep original file fields stable and add public URLs only at the API boundary. */
export function serializeDeviationFile<T extends FileWithVariants>(file: T) {
  return {
    ...file,
    variants: (file.variants ?? []).map((variant) => ({
      ...variant,
      storageUrl: getPublicUrl(variant.storageKey),
    })),
  };
}

export function serializeDeviationFiles<T extends FileWithVariants>(files: T[] | null | undefined) {
  return (files ?? []).map(serializeDeviationFile);
}

/**
 * Lock the user's posts for a change to their files and load them as they are now. Changes to
 * the same post then run one after the other, and the publisher waits for them.
 */
export async function lockPostsWithFiles(
  tx: Prisma.TransactionClient,
  postIds: string[],
  userId: string
): Promise<(Deviation & { files: DeviationFile[] })[]> {
  await lockPosts(tx, postIds);
  const posts = await tx.deviation.findMany({
    where: { id: { in: postIds }, userId },
    include: { files: true },
  });
  // Publish now sends the files that were there when somebody clicked it
  if (posts.some((post) => isBeingPublished(post) || post.status === 'publishing')) {
    throw new AppError(
      409,
      'This post is being published right now, so its files cannot be changed. Try again in a few minutes.',
      { code: 'being_published' }
    );
  }
  return posts;
}

/** The same for adding or ordering files, which a finished or trashed post does not accept. */
export async function lockPostForEdit(
  tx: Prisma.TransactionClient,
  postId: string,
  userId: string
) {
  const [post] = await lockPostsWithFiles(tx, [postId], userId);
  if (!post) throw new AppError(404, 'This post was deleted.');
  if (post.status === 'published') {
    throw new AppError(400, 'This post is published, so its files cannot be changed.');
  }
  if (post.status === 'trashed') {
    throw new AppError(409, 'This post is in the trash. Restore it first.');
  }
  return post;
}
