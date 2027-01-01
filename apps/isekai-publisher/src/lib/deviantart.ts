import { prisma, User, Deviation, DeviationFile } from '../db/index.js';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import type { UploadMode } from '@isekai/shared';
import { getDeviantArtAccessToken, stashUploadTitle } from '@isekai/shared';
import { getS3Client, getStorageConfig } from '@isekai/shared/storage';

// DeviantArt API response types
interface DeviantArtTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

interface DeviantArtStashSubmitResponse {
  itemid: string;
  stackid: string;
}

interface DeviantArtPublishResponse {
  deviationid?: string;
  deviationId?: string;
  url: string;
}

const DEVIANTART_TOKEN_URL = 'https://www.deviantart.com/oauth2/token';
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

export interface PublishResult {
  deviationId: string;
  url: string;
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

// Helper function to upload a single file to DeviantArt
async function uploadSingleFileToDeviantArt(
  file: DeviationFile,
  deviation: Deviation,
  accessToken: string,
  isMultiImage: boolean = false
): Promise<PublishResult> {
  let itemId: string;

  // Check if we already have a stashItemId from a previous attempt
  if (deviation.stashItemId) {
    console.log(`Reusing existing stash item ID: ${deviation.stashItemId}`);
    itemId = deviation.stashItemId;
  } else {
    // Upload to sta.sh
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

    if (deviation.description) {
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
        error.message = `DeviantArt validation error: ${errorText}`;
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
    itemId = String(rawItemId);

    console.log(
      `Item uploaded to stash with ID: ${itemId} (type: ${typeof itemId}), storing for future retries...`
    );

    // Store the itemId in the database to avoid duplicate uploads on retry
    await prisma.deviation.update({
      where: { id: deviation.id },
      data: { stashItemId: itemId, updatedAt: new Date() },
    });
  }

  // Check if this is Sta.sh-only mode (don't publish, just submit)
  if (deviation.stashOnly) {
    console.log(`Sta.sh-only mode enabled. Skipping publish step for stash item ${itemId}`);
    return {
      deviationId: itemId, // Return stashItemId in deviationId field for consistency
      url: '', // No URL for Sta.sh-only items
    };
  }

  console.log(`Now publishing stash item ${itemId}...`);

  // Step 2: Publish the stashed item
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

  const publishResponse = await fetch(`${DEVIANTART_API_URL}/stash/publish`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: publishBody,
  });

  if (!publishResponse.ok) {
    const errorText = await publishResponse.text();
    const retryAfter = publishResponse.headers.get('Retry-After');
    console.error('DeviantArt publish failed:', {
      status: publishResponse.status,
      error: errorText,
      retryAfter,
    });

    const error: any = new Error(`DeviantArt publish error: ${publishResponse.status}`);
    error.status = publishResponse.status;
    error.retryAfter = retryAfter;
    error.responseBody = errorText;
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

export async function publishToDeviantArt(
  deviation: Deviation & { files: DeviationFile[] },
  user: User,
  uploadMode: UploadMode
): Promise<PublishResult | PublishResult[]> {
  // Refresh token if needed
  const accessToken = await refreshTokenIfNeeded(user);

  if (!deviation.files || deviation.files.length === 0) {
    throw new Error('No files to upload');
  }

  // Sort files by sortOrder to ensure correct order
  const sortedFiles = [...deviation.files].sort((a, b) => a.sortOrder - b.sortOrder);

  if (uploadMode === 'multiple') {
    // Multiple mode: Create separate deviation for each file
    const results: PublishResult[] = [];

    for (const file of sortedFiles) {
      console.log(`Publishing file ${file.originalFilename} as separate deviation...`);

      // Refresh token before EACH file upload to prevent expiration during long batch uploads
      const freshAccessToken = await refreshTokenIfNeeded(user);

      const result = await uploadSingleFileToDeviantArt(file, deviation, freshAccessToken, false);
      results.push(result);

      // Adaptive delay between uploads to avoid rate limiting
      if (sortedFiles.indexOf(file) < sortedFiles.length - 1) {
        const baseDelay = 3000; // 3 seconds base delay
        const jitter = Math.random() * 1000; // 0-1s jitter
        const delay = baseDelay + jitter;

        console.log(`Waiting ${Math.round(delay)}ms before next upload to respect rate limits`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    return results;
  } else {
    // Single mode: Upload first file (multi-image support TBD)
    // TODO: Research DeviantArt multi-image API
    // For now, we only upload the primary (first) file
    console.log(`Publishing single deviation with ${sortedFiles.length} file(s)...`);

    if (sortedFiles.length > 1) {
      console.warn('Multi-image upload not yet supported. Uploading first file only.');
    }

    const primaryFile = sortedFiles[0];
    return await uploadSingleFileToDeviantArt(
      primaryFile,
      deviation,
      accessToken,
      sortedFiles.length > 1
    );
  }
}
