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

import type { Deviation, PrismaClient } from '@prisma/client';
import type { PublishResult } from './types.js';

/**
 * Automatically create sale queue entry if automation has it enabled
 *
 * This function is called after successful deviation publish to create a sale queue
 * entry when the automation has auto-add-to-sale-queue enabled.
 *
 * @param deviation - The deviation that was published
 * @param tx - Prisma transaction client
 * @param logger - Logger instance
 */
async function autoCreateSaleQueue(deviation: any, tx: any, logger: any): Promise<void> {
  // Only proceed if scheduled by automation
  if (!deviation.automationId) {
    return;
  }

  // Skip if Sta.sh-only
  if (deviation.stashOnly) {
    logger.info('Skipping sale queue - Sta.sh only mode', {
      deviationId: deviation.id,
    });
    return;
  }

  try {
    // Fetch automation with preset
    const automation = await tx.automation.findUnique({
      where: { id: deviation.automationId },
      include: { saleQueuePreset: true },
    });

    // Check if sale queue is enabled
    if (!automation?.autoAddToSaleQueue || !automation.saleQueuePresetId) {
      return;
    }

    const preset = automation.saleQueuePreset;
    if (!preset || preset.archivedAt) {
      logger.warn('Sale queue preset not found', {
        automationId: automation.id,
        presetId: automation.saleQueuePresetId,
      });
      return;
    }

    // Calculate final price (always INT in cents)
    let finalPrice: number;
    if (preset.minPrice !== null && preset.maxPrice !== null) {
      // Random price within range - use Math.floor to ensure INT
      const range = preset.maxPrice - preset.minPrice;
      finalPrice = preset.minPrice + Math.floor(Math.random() * (range + 1));
      logger.info('Using random price', {
        minPrice: preset.minPrice,
        maxPrice: preset.maxPrice,
        finalPrice,
      });
    } else {
      // Fixed price
      finalPrice = preset.price;
      logger.info('Using fixed price', { finalPrice });
    }

    // Create sale queue entry with calculated price
    await tx.saleQueue.create({
      data: {
        userId: deviation.userId,
        deviationId: deviation.id,
        pricePresetId: preset.id,
        price: finalPrice,
        currency: preset.currency,
        status: 'pending',
      },
    });

    logger.info('Created sale queue entry', {
      deviationId: deviation.id,
      presetId: preset.id,
      finalPrice,
    });
  } catch (error: any) {
    // Handle duplicate (unique constraint on deviationId)
    if (error.code === 'P2002') {
      logger.info('Sale queue entry already exists', {
        deviationId: deviation.id,
      });
      return;
    }

    // Log error but don't fail the publish
    logger.warn('Failed to create sale queue entry', {
      error: error.message,
      deviationId: deviation.id,
    });
  }
}

/**
 * Save a post whose files are all live. `result` is the first file's, which becomes the
 * post's main link. Its DeviantArt id is unknown when the artist gave the link.
 */
export async function savePublished(
  prisma: PrismaClient,
  post: Deviation,
  result: PublishResult,
  logger: any,
  publishedAt = new Date()
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.deviation.update({
      where: { id: post.id },
      data: {
        status: 'published',
        publishedAt,
        errorMessage: null,
        deviationId: result.deviationId,
        deviationUrl: result.url,
        postCountIncremented: true,
        updatedAt: new Date(),
      },
    });
  });

  if (!post.automationId) return;

  // On its own: in Postgres one failed statement undoes the whole transaction, even if
  // the error is caught, and the post would not be saved as published.
  try {
    await prisma.$transaction((tx) => autoCreateSaleQueue(post, tx, logger));
  } catch (error) {
    logger.warn('Failed to create sale queue entry', {
      error: error instanceof Error ? error.message : String(error),
      deviationId: post.id,
    });
  }
}
