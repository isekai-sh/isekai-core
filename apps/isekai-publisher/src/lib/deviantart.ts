import { prisma, User, Deviation, DeviationFile } from '../db/index.js';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import type { PublishResult } from '@isekai/shared';
import { getDeviantArtAccessToken, stashUploadTitle } from '@isekai/shared';
import { getS3Client, getStorageConfig } from '@isekai/shared/storage';

// DeviantArt API response types
interface DeviantArtStashSubmitResponse {
  itemid: string;
  stackid: string;
}

interface DeviantArtPublishResponse {
  deviationid?: string;
  deviationId?: string;
  url: string;
}

interface DeviantArtGalleryResponse {
  results?: {
    deviationid: string;
    url?: string;
    title?: string;
    published_time?: string; // Seconds since 1970
    is_deleted?: boolean;
  }[];
  has_more?: boolean;
  next_offset?: number | null;
}

const DEVIANTART_API_URL = 'https://www.deviantart.com/api/v1/oauth2';

// Get S3 client and config from shared storage module
const s3Client = getS3Client();
const storageConfig = getStorageConfig();

export async function refreshTokenIfNeeded(user: User): Promise<string> {
  return getDeviantArtAccessToken(user.id, {
    prisma,
    clientId: process.env.DEVIANTART_CLIENT_ID!,
    clientSecret: process.env.DEVIANTART_CLIENT_SECRET!,
    refreshTokenExpiryDays: 90,
    logger: {
      info: (message, context) => console.log(message, context || {}),
      warn: (message, context) => console.warn(message, context || {}),
      error: (message, context) => console.error(message, context || {}),
    },
  });
}

export interface RefreshTokenStatus {
  isValid: boolean;
  isExpiringSoon: boolean;
  expiresAt: Date;
  daysUntilExpiry: number;
}

export function getRefreshTokenStatus(user: User): RefreshTokenStatus {
  const now = new Date();
  const expiresAt = user.refreshTokenExpiresAt;
  const daysUntilExpiry = Math.floor((expiresAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  return {
    isValid: expiresAt > now,
    isExpiringSoon: daysUntilExpiry <= 14, // Warning threshold
    expiresAt,
    daysUntilExpiry,
  };
}

// Helper function to fetch file from S3 storage
async function fetchFileFromStorage(storageKey: string): Promise<Buffer> {
  const getCommand = new GetObjectCommand({
    Bucket: storageConfig.bucketName,
    Key: storageKey,
  });

  const response = await s3Client.send(getCommand);
  if (!response.Body) {
    throw new Error('Failed to fetch file from storage');
  }

  // Convert stream to buffer
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.Body as any) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** DeviantArt's own error code from an error body. Each endpoint has its own list. */
function parseErrorCode(body: string): number | undefined {
  try {
    const code = JSON.parse(body).error_code;
    return code === undefined || code === null ? undefined : Number(code);
  } catch {
    return undefined;
  }
}

/** What DeviantArt says is wrong with a post, for the artist to read. */
function parseErrorReason(body: string): string {
  try {
    const { error_description: reason } = JSON.parse(body);
    if (typeof reason === 'string' && reason.trim()) return reason.trim().slice(0, 500);
  } catch {
    // Not JSON
  }
  return body.trim().slice(0, 500);
}

/** Documented for /stash/submit: the submission to overwrite does not exist, for example. */
const SUBMIT_CLIENT_ERROR = 1;

/** True if the Sta.sh item to overwrite is gone: deleted by hand, or published. */
export function isStashItemGone(error: any): boolean {
  return error?.status === 400 && error.errorCode === SUBMIT_CLIENT_ERROR;
}

/**
 * Upload a file with its metadata to Sta.sh. With `itemId` it replaces the file and
 * metadata of that item, which keeps its links valid.
 *
 * @returns the Sta.sh item id
 */
export async function uploadToStash(
  file: DeviationFile,
  deviation: Deviation,
  accessToken: string,
  existingItemId?: string | null
): Promise<string> {
  // Fetch file from S3 storage
  const fileBuffer = await fetchFileFromStorage(file.storageKey);

  // Create form data for DeviantArt upload
  const formData = new FormData();
  const blob = new Blob([fileBuffer], { type: file.mimeType });
  formData.append('file', blob, file.originalFilename);

  // For multi-image deviations, use the main deviation title
  // For single files in multiple mode, could use original filename
  // DeviantArt rejects Sta.sh titles longer than 50 UTF-8 bytes (despite
  // describing the limit as characters). Keep Core's full title, but send
  // the longest valid Unicode prefix to Sta.sh.
  const stashTitle = stashUploadTitle(deviation.title);
  formData.append('title', stashTitle);

  if (existingItemId) {
    formData.append('itemid', existingItemId);
    // What is empty or off is sent too, or the item would keep its old values
    formData.append('artist_comments', deviation.description ?? '');
    if (!deviation.isMature) formData.append('is_mature', 'false');
    if (!deviation.isAiGenerated) formData.append('is_ai_generated', 'false');
    if (!deviation.displayResolution) formData.append('display_resolution', '0');
  } else if (deviation.description) {
    formData.append('artist_comments', deviation.description);
  }

  // Note: Tags are NOT sent during stash/submit - they will be added during publish
  // This is because DeviantArt's stash/submit doesn't properly handle tags

  if (deviation.isMature) {
    formData.append('is_mature', 'true');
    if (deviation.matureLevel) {
      formData.append('mature_level', deviation.matureLevel);
    }
  }

  if (deviation.categoryPath) {
    formData.append('catpath', deviation.categoryPath);
  }

  // Note: Gallery IDs are also NOT sent during stash/submit - will be added during publish

  if (deviation.allowComments !== undefined) {
    formData.append('allow_comments', deviation.allowComments.toString());
  }

  // Always send allow_free_download (DeviantArt needs explicit false)
  formData.append('allow_free_download', deviation.allowFreeDownload.toString());

  // Send watermark and display resolution settings
  if (deviation.addWatermark !== undefined) {
    formData.append('add_watermark', deviation.addWatermark.toString());
  }

  if (deviation.displayResolution !== undefined && deviation.displayResolution > 0) {
    formData.append('display_resolution', deviation.displayResolution.toString());
  }

  if (deviation.isAiGenerated) {
    formData.append('is_ai_generated', 'true');
  }

  // Submit to DeviantArt
  const uploadResponse = await fetch(`${DEVIANTART_API_URL}/stash/submit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    body: formData,
  });

  if (!uploadResponse.ok) {
    const errorText = await uploadResponse.text();

    // Extract headers for rate limiting and debugging
    const retryAfter = uploadResponse.headers.get('Retry-After');
    const xRateLimit = uploadResponse.headers.get('X-RateLimit-Reset');
    const xRateLimitRemaining = uploadResponse.headers.get('X-RateLimit-Remaining');

    console.error('DeviantArt upload failed:', {
      status: uploadResponse.status,
      error: errorText,
      retryAfter,
      xRateLimit,
      xRateLimitRemaining,
    });

    // Build detailed error with headers
    const error: any = new Error(`DeviantArt API error: ${uploadResponse.status}`);
    error.status = uploadResponse.status;
    error.statusCode = uploadResponse.status;
    error.response = uploadResponse;
    error.retryAfter = retryAfter;
    error.rateLimitReset = xRateLimit;
    error.rateLimitRemaining = xRateLimitRemaining;
    error.headers = Object.fromEntries(uploadResponse.headers.entries());
    error.responseBody = errorText;
    error.errorCode = parseErrorCode(errorText);

    // Specific error messages based on status code
    if (uploadResponse.status === 429) {
      error.message = retryAfter
        ? `DeviantArt API rate limit exceeded. Retry after ${retryAfter} seconds.`
        : 'DeviantArt API rate limit exceeded. Please try again later.';
    } else if (uploadResponse.status === 401) {
      error.message = 'DeviantArt authentication failed. Please reconnect your account.';
    } else if (uploadResponse.status === 403) {
      error.message = 'DeviantArt permission denied. Check your account permissions.';
    } else if (uploadResponse.status === 400) {
      error.message = `DeviantArt validation error: ${parseErrorReason(errorText)}`;
    } else if (uploadResponse.status >= 500) {
      error.message = `DeviantArt server error (${uploadResponse.status}). This is temporary.`;
    } else {
      error.message = `DeviantArt API error: ${uploadResponse.status} ${errorText}`;
    }

    throw error;
  }

  const uploadResult = (await uploadResponse.json()) as DeviantArtStashSubmitResponse;

  // Log the full response for debugging
  console.log('DeviantArt stash/submit response:', JSON.stringify(uploadResult, null, 2));

  // The stash/submit response should contain itemid or stackid
  const rawItemId = uploadResult.itemid || uploadResult.stackid;

  if (!rawItemId) {
    console.error('DeviantArt response missing item/stack ID. Full response:', uploadResult);
    throw new Error(
      `DeviantArt did not return an item ID. Response keys: ${Object.keys(uploadResult).join(', ')}`
    );
  }

  // Convert to string explicitly (DeviantArt returns numeric IDs, but Prisma expects String)
  const itemId = String(rawItemId);

  console.log(`Item uploaded to stash with ID: ${itemId}`);
  return itemId;
}

/** Connection errors that come before anything is sent. */
const NOT_SENT_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function neverReachedDeviantArt(error: any): boolean {
  const cause = error?.cause;
  return NOT_SENT_CODES.has(cause?.code) || cause?.syscall === 'connect';
}

/** /stash/publish codes for an item that is gone or already published: it may be live. */
const PUBLISH_MAYBE_LIVE_CODES = [7, 9];

/**
 * True if this answer to a publish call means that nothing went live. A server error or a
 * timeout at their end (408) says nothing about it.
 */
function isRefusal(status: number, errorCode: number | undefined): boolean {
  if (status < 400 || status >= 500 || status === 408 || status === 409) return false;
  return errorCode === undefined || !PUBLISH_MAYBE_LIVE_CODES.includes(errorCode);
}

/**
 * Publish a Sta.sh item. Never call it again for the same image unless the error has
 * `nothingPublished`: after any other error the image may be live.
 */
export async function publishStashItem(
  itemId: string,
  deviation: Deviation,
  accessToken: string
): Promise<PublishResult> {
  // Build form data manually to properly handle arrays
  const formParts: string[] = [
    `itemid=${encodeURIComponent(itemId)}`,
    `is_mature=${deviation.isMature ? 'true' : 'false'}`,
  ];

  // Start with is_dirty=false, will change if we add tags/galleries
  let isDirty = false;

  if (deviation.isMature && deviation.matureLevel) {
    formParts.push(`mature_level=${encodeURIComponent(deviation.matureLevel)}`);
  }

  // Add metadata settings
  if (deviation.allowComments !== undefined) {
    formParts.push(`allow_comments=${deviation.allowComments ? 'true' : 'false'}`);
  }

  // Always send allow_free_download (DeviantArt needs explicit false)
  formParts.push(`allow_free_download=${deviation.allowFreeDownload ? 'true' : 'false'}`);

  // Send watermark and display resolution settings
  if (deviation.addWatermark !== undefined) {
    formParts.push(`add_watermark=${deviation.addWatermark ? 'true' : 'false'}`);
  }

  if (deviation.displayResolution !== undefined && deviation.displayResolution > 0) {
    formParts.push(`display_resolution=${deviation.displayResolution}`);
  }

  // Sanitize and add tags as array with brackets (replace spaces with underscores, DeviantArt allows only letters/numbers/underscore)
  if (deviation.tags && deviation.tags.length > 0) {
    const sanitizedTags = deviation.tags
      .map((tag) => tag.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, ''))
      .filter((tag) => tag.length > 0);

    if (sanitizedTags.length > 0) {
      // Send as array with brackets (don't encode the brackets): tags[]=dog&tags[]=cat
      sanitizedTags.forEach((tag) => {
        formParts.push(`tags[]=${encodeURIComponent(tag)}`);
      });
      isDirty = true;
      console.log(`Adding ${sanitizedTags.length} tags to publish: ${sanitizedTags.join(', ')}`);
    }
  }

  // Add gallery folders as array with brackets
  if (deviation.galleryIds && deviation.galleryIds.length > 0) {
    deviation.galleryIds.forEach((galleryId) => {
      formParts.push(`galleryids[]=${encodeURIComponent(galleryId)}`);
    });
    isDirty = true;
    console.log(
      `Adding ${deviation.galleryIds.length} gallery IDs to publish: ${deviation.galleryIds.join(', ')}`
    );
  }

  formParts.push(`is_dirty=${isDirty ? 'true' : 'false'}`);

  const publishBody = formParts.join('&');
  console.log('Publishing with body:', publishBody);

  let publishResponse: Response;
  try {
    publishResponse = await fetch(`${DEVIANTART_API_URL}/stash/publish`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: publishBody,
    });
  } catch (error) {
    if (neverReachedDeviantArt(error)) Object.assign(error as Error, { nothingPublished: true });
    throw error;
  }

  if (!publishResponse.ok) {
    const errorText = await publishResponse.text();
    const retryAfter = publishResponse.headers.get('Retry-After');
    console.error('DeviantArt publish failed:', {
      status: publishResponse.status,
      error: errorText,
      retryAfter,
    });

    // Only for a refused post. In other answers the text could change how the error is handled.
    const reason = publishResponse.status === 400 ? parseErrorReason(errorText) : '';
    const error: any = new Error(
      `DeviantArt publish error: ${publishResponse.status}${reason && ` - ${reason}`}`
    );
    error.status = publishResponse.status;
    error.retryAfter = retryAfter;
    error.responseBody = errorText;
    error.nothingPublished = isRefusal(publishResponse.status, parseErrorCode(errorText));
    throw error;
  }

  const publishResult = (await publishResponse.json()) as DeviantArtPublishResponse;
  console.log('DeviantArt stash/publish response:', JSON.stringify(publishResult, null, 2));

  // The publish response should contain the deviation info
  const deviationId = publishResult.deviationid || publishResult.deviationId;
  const url = publishResult.url;

  if (!deviationId) {
    console.error(
      'DeviantArt publish response missing deviation ID. Full response:',
      publishResult
    );
    throw new Error(
      `DeviantArt did not return a deviation ID after publishing. Response keys: ${Object.keys(publishResult).join(', ')}`
    );
  }

  console.log(`Successfully published deviation: ${deviationId} at ${url}`);

  return {
    deviationId: deviationId,
    url: url || `https://www.deviantart.com/deviation/${deviationId}`,
  };
}

export interface GalleryItem {
  deviationId: string;
  url: string;
  title: string;
  publishedAt: Date;
}

/** One page of the account's own gallery. Not documented: that the newest come first. */
export async function fetchGalleryPage(
  accessToken: string,
  offset: number
): Promise<{ items: GalleryItem[]; nextOffset: number | null }> {
  const query = new URLSearchParams({
    limit: '24',
    offset: String(offset),
    mature_content: 'true',
  });
  const response = await fetch(`${DEVIANTART_API_URL}/gallery/all?${query}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error(`DeviantArt gallery error: ${response.status}`), {
      status: response.status,
    });
  }

  const page = (await response.json()) as DeviantArtGalleryResponse;
  const items = (page.results ?? [])
    .filter((item) => !item.is_deleted && item.url && item.published_time)
    .map((item) => ({
      deviationId: item.deviationid,
      url: item.url!,
      title: item.title ?? '',
      publishedAt: new Date(Number(item.published_time) * 1000),
    }));
  return { items, nextOffset: page.has_more ? (page.next_offset ?? null) : null };
}
