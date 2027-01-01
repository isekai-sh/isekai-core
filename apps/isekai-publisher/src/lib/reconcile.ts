import { mayBeLive, filesInOrder, FILE_MAY_BE_LIVE, stashUploadTitle } from '@isekai/shared';
import { prisma, type Deviation, type DeviationFile, type User } from '../db/index.js';
import { fetchGalleryPage, refreshTokenIfNeeded, type GalleryItem } from './deviantart.js';
import { saveFileResult } from './file-publisher.js';

const MINUTE_MS = 60_000;
/** A new post may take a while to show up in the gallery. */
const KEEP_LOOKING_MS = 15 * MINUTE_MS;
/** DeviantArt's clock may differ from ours, and a call may finish after we gave up on it. */
const CLOCK_DIFFERENCE_MS = 2 * MINUTE_MS;
const LATEST_FINISH_MS = 10 * MINUTE_MS;
const MAX_GALLERY_PAGES = 3;

type Post = Deviation & { files: DeviationFile[] };

/** The gallery's items with this post's title from around the time the call was made. */
async function findCandidates(title: string, startedAt: Date, user: User): Promise<GalleryItem[]> {
  const accessToken = await refreshTokenIfNeeded(user);
  const from = startedAt.getTime() - CLOCK_DIFFERENCE_MS;
  const until = startedAt.getTime() + LATEST_FINISH_MS;
  const found = new Map<string, GalleryItem>();

  let offset: number | null = 0;
  for (let page = 0; page < MAX_GALLERY_PAGES && offset !== null; page++) {
    const { items, nextOffset } = await fetchGalleryPage(accessToken, offset);
    for (const item of items) {
      const time = item.publishedAt.getTime();
      if (item.title.trim() === title && time >= from && time <= until) {
        found.set(item.deviationId, item);
      }
    }
    offset = nextOffset;
  }
  if (found.size === 0) return [];

  // Leave out what Core already knows to be another file
  const ids = [...found.keys()];
  const [files, posts] = await Promise.all([
    prisma.deviationFile.findMany({
      where: { daDeviationId: { in: ids } },
      select: { daDeviationId: true },
    }),
    prisma.deviation.findMany({
      where: { deviationId: { in: ids } },
      select: { deviationId: true },
    }),
  ]);
  for (const file of files) found.delete(file.daDeviationId!);
  for (const post of posts) found.delete(post.deviationId!);
  return [...found.values()];
}

/** True if the gallery item could just as well belong to another file with this title. */
async function hasNamesake(post: Post, title: string, startedAt: Date): Promise<boolean> {
  if (post.files.filter((file) => mayBeLive([file])).length > 1) return true;
  const namesakes = await prisma.deviation.count({
    where: {
      userId: post.userId,
      id: { not: post.id },
      title: { contains: title },
      OR: [
        { publishedAt: { gte: new Date(startedAt.getTime() - CLOCK_DIFFERENCE_MS) } },
        { files: { some: FILE_MAY_BE_LIVE } },
      ],
    },
  });
  return namesakes > 0;
}

/**
 * Settle the files of a post that may already be live, by looking for them in the gallery.
 * Sends nothing.
 *
 * Only a find counts. Not finding a file does not prove that it is not live, and the Sta.sh
 * endpoints that could show whether its item is still there were withdrawn in 2024. So the
 * artist decides about everything that is not found or not clear.
 */
export async function reconcileFiles(post: Post, user: User): Promise<'resolved' | 'wait' | 'ask'> {
  const title = stashUploadTitle(post.title);

  for (const file of filesInOrder(post.files)) {
    if (!mayBeLive([file])) continue;
    // Left by a version that did not record the start: there is no time to search around
    if (!file.publishStartedAt) return 'ask';

    try {
      const candidates = await findCandidates(title, file.publishStartedAt, user);
      if (candidates.length > 1) return 'ask';
      if (candidates.length === 1) {
        if (await hasNamesake(post, title, file.publishStartedAt)) return 'ask';
        await saveFileResult(file.id, candidates[0]);
        console.log(`Found file ${file.id} live at ${candidates[0].url}`);
        continue;
      }
    } catch (error) {
      console.error(`Could not check whether file ${file.id} is live:`, error);
    }

    const isRecent = Date.now() - file.publishStartedAt.getTime() < KEEP_LOOKING_MS;
    return isRecent ? 'wait' : 'ask';
  }

  return 'resolved';
}
