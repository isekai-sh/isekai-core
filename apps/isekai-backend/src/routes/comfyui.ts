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

import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import {
  validateFileType,
  validateFileSize,
  generateStorageKey,
  uploadToStorage,
  getPublicUrl,
  checkStorageLimit,
} from '../lib/upload-service.js';
import { env } from '../lib/env.js';
import { apiKeyAuthMiddleware } from '../middleware/api-key-auth.js';
import { comfyUIUploadLimiter } from '../middleware/rate-limit.js';
import sharp from 'sharp';
import {
  abandonUpload,
  claimUpload,
  isThumbnailMimeType,
  reserveUpload,
  THUMBNAIL_VERSION,
} from '@isekai/shared/storage';
import { finishGenerationRun } from '@isekai/shared';
import { queueThumbnailGenerationNonFatal } from '../queues/thumbnails.js';

const router = Router();

/** Longer than any request, so the file of a running upload is never deleted. */
const UPLOAD_HOLD_MS = 60 * 60 * 1000;

// Configure multer for memory storage
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB
  },
});

// Apply API key auth and rate limiting to all routes
router.use(apiKeyAuthMiddleware);
router.use(comfyUIUploadLimiter);

// Validation schema for metadata
const uploadMetadataSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().optional(),
    tags: z.string().optional(), // JSON string array
    isMature: z.string().optional(), // "true" or "false"
    matureLevel: z.enum(['moderate', 'strict']).optional(),
    isAiGenerated: z.string().optional(), // "true" or "false"
    reviewPolicy: z.enum(['manual_review', 'direct_to_draft']).default('manual_review'),
    generationRunId: z.string().uuid().optional(),
    generationOutputKey: z.string().min(1).max(200).optional(),
    generationQa: z.string().max(12_000).optional(),
    status: z.never().optional(), // Status must be selected through reviewPolicy.
  })
  .superRefine((data, context) => {
    if (Boolean(data.generationRunId) !== Boolean(data.generationOutputKey)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'generationRunId and generationOutputKey must be provided together',
      });
    }
  });

const generationQaSchema = z.object({
  source: z.literal('visual_qa'),
  approved: z.boolean(),
  score: z.number().min(0).max(100).nullable(),
  reasons: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(500),
        category: z.string().trim().min(1).max(100).optional(),
        location: z.string().trim().min(1).max(100).optional(),
      })
    )
    .max(12),
});

function parseGenerationQa(value: string | undefined) {
  if (!value) return null;

  try {
    const result = generationQaSchema.safeParse(JSON.parse(value));
    if (result.success) return result.data;
  } catch {
    // Handled by the common invalid-report response below.
  }

  throw new AppError(400, 'Invalid generation QA report');
}

// ComfyUI Upload Endpoint
router.post('/upload', upload.single('file'), async (req, res) => {
  const user = req.user!;
  const file = req.file;

  if (!file) {
    throw new AppError(400, 'No file provided');
  }

  // Validate file type
  if (!validateFileType(file.mimetype)) {
    throw new AppError(400, 'Invalid file type. Allowed: JPEG, PNG, GIF, WebP, MP4, WebM, MOV');
  }

  // Validate file size
  if (!validateFileSize(file.size)) {
    throw new AppError(400, 'File size exceeds 50MB limit');
  }

  // Parse metadata from form fields without exposing Zod internals to API clients.
  const metadataResult = uploadMetadataSchema.safeParse(req.body);
  if (!metadataResult.success) {
    throw new AppError(400, 'Invalid upload metadata');
  }
  const metadata = metadataResult.data;
  const generationQa = parseGenerationQa(metadata.generationQa);

  const generationRun = metadata.generationRunId
    ? await prisma.generationRun.findFirst({
        where: { id: metadata.generationRunId, userId: user.id },
      })
    : null;

  if (metadata.generationRunId && !generationRun) {
    throw new AppError(404, 'Generation run not found');
  }
  if (generationRun && generationRun.outputKey !== metadata.generationOutputKey) {
    throw new AppError(409, 'Generation output key does not match this run');
  }
  if (generationRun?.status === 'cancelled') {
    throw new AppError(409, 'Generation run was cancelled');
  }

  const findReceived = async () => {
    if (!metadata.generationOutputKey) return null;
    const existingDeviation = await prisma.deviation.findUnique({
      where: { generationOutputKey: metadata.generationOutputKey },
    });
    if (!existingDeviation) return null;
    if (existingDeviation.userId !== user.id) {
      throw new AppError(409, 'Generation output key is already in use');
    }
    return {
      success: true,
      deviationId: existingDeviation.id,
      generationRunId: generationRun?.id,
      status: existingDeviation.status,
      message: 'Upload already received for this generation run.',
    };
  };
  const received = await findReceived();
  if (received) return res.status(200).json(received);

  const reviewPolicy = generationRun?.outputPolicy ?? metadata.reviewPolicy;
  if (reviewPolicy === 'direct_to_draft' && !env.COMFYUI_ALLOW_DIRECT_TO_DRAFT) {
    throw new AppError(403, 'Direct-to-draft uploads are disabled');
  }

  // Parse tags if provided
  let tags: string[] = [];
  if (metadata.tags) {
    try {
      tags = z.array(z.string()).parse(JSON.parse(metadata.tags));
    } catch {
      throw new AppError(400, 'Invalid tags format (must be JSON array)');
    }
  }

  // Extract image/video metadata
  let width: number | null = null;
  let height: number | null = null;
  const duration: number | null = null; // For videos, would need ffprobe

  if (file.mimetype.startsWith('image/')) {
    try {
      const imageMetadata = await sharp(file.buffer).metadata();
      width = imageMetadata.width || null;
      height = imageMetadata.height || null;
    } catch {
      // An automation would otherwise send it, and DeviantArt would refuse it
      throw new AppError(400, 'This image is damaged or of an unknown kind, so it was not added.');
    }
  }

  const storageKey = generateStorageKey(user.id, file.originalname);
  const storageUrl = getPublicUrl(storageKey);

  const requestedStatus = reviewPolicy === 'direct_to_draft' ? 'draft' : 'review';

  // The object is deleted later unless the transaction that saves its post claims it. So it
  // is never lost for a saved post, even if the answer to the commit gets lost, and never
  // stays behind without one.
  await reserveUpload(prisma, storageKey, UPLOAD_HOLD_MS);

  const saved = await (async () => {
    try {
      await uploadToStorage(storageKey, file.buffer, file.mimetype);

      return await prisma.$transaction(async (tx) => {
        if (!(await claimUpload(tx, storageKey))) {
          throw new AppError(409, 'The upload took too long. Send the file again.');
        }
        const createdDeviation = await tx.deviation.create({
          data: {
            userId: user.id,
            status: requestedStatus,
            ingestSource: reviewPolicy,
            curationStatus: reviewPolicy === 'direct_to_draft' ? 'uncurated' : 'curated',
            // Direct-to-draft is the only new-ingest path that enters Curation.
            // Manual review becomes curated when a person approves it.
            curatedAt: null,
            title: metadata.title || file.originalname.replace(/\.[^/.]+$/, ''),
            description: metadata.description,
            tags: tags,
            isMature: metadata.isMature === 'true',
            matureLevel: metadata.matureLevel,
            isAiGenerated: metadata.isAiGenerated !== 'false', // Default true for ComfyUI
            uploadMode: 'single',
            ...(generationRun
              ? {
                  generationRunId: generationRun.id,
                  generationOutputKey: generationRun.outputKey,
                }
              : {}),
            ...(generationQa ? { generationQa } : {}),
          },
        });

        const createdFile = await tx.deviationFile.create({
          data: {
            deviationId: createdDeviation.id,
            originalFilename: file.originalname,
            storageKey,
            storageUrl,
            mimeType: file.mimetype,
            fileSize: file.size,
            width,
            height,
            duration,
            sortOrder: 0,
            thumbnailStatus: isThumbnailMimeType(file.mimetype) ? 'pending' : 'skipped',
            thumbnailVersion: isThumbnailMimeType(file.mimetype) ? 0 : THUMBNAIL_VERSION,
            thumbnailUpdatedAt: isThumbnailMimeType(file.mimetype) ? null : new Date(),
          },
        });

        if (generationRun) {
          const isCompleted = await finishGenerationRun(
            tx,
            {
              id: generationRun.id,
              recipeId: generationRun.recipeId,
              where: {
                userId: user.id,
                status: { in: ['queued', 'submitted', 'failed', 'timed_out'] },
              },
            },
            { status: 'completed' }
          );
          if (!isCompleted) {
            throw new AppError(409, 'Generation run can no longer accept an output');
          }
        }

        return { deviation: createdDeviation, deviationFile: createdFile };
      });
    } catch (error) {
      try {
        await abandonUpload(prisma, storageKey);
      } catch (cleanupError) {
        console.error('ComfyUI upload failed, its file is deleted later:', cleanupError);
      }
      // The same output sent twice at once: the other request saved it
      if ((error as { code?: string }).code === 'P2002') return null;
      throw error;
    }
  })();
  if (!saved) {
    const other = await findReceived();
    if (!other) throw new AppError(409, 'This upload was already received');
    return res.status(200).json(other);
  }
  const { deviation, deviationFile } = saved;

  if (isThumbnailMimeType(file.mimetype)) {
    await queueThumbnailGenerationNonFatal(deviationFile.id);
  }

  const message =
    deviation.status === 'draft'
      ? 'Upload successful. Deviation saved as draft.'
      : 'Upload successful. Deviation pending review.';

  res.status(201).json({
    success: true,
    deviationId: deviation.id,
    ...(generationRun ? { generationRunId: generationRun.id } : {}),
    status: deviation.status,
    message,
  });
});

export { router as comfyuiRouter };
