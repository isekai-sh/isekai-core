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
import { z } from 'zod';
import { prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';

const router = Router();

// Validation schemas
/** null means "no range", which is how a range preset becomes a fixed one. */
const rangeBound = z.number().int().min(100).max(1000000).nullable().optional(); // Cents

const createPresetSchema = z
  .object({
    name: z.string().min(1).max(100),
    price: z.number().int().min(100).max(1000000).optional(), // Fixed price ($1 to $10,000 in cents)
    minPrice: rangeBound,
    maxPrice: rangeBound,
    currency: z.string().default('USD'),
    description: z.string().optional(),
    isDefault: z.boolean().optional().default(false),
    sortOrder: z.number().int().optional().default(0),
  })
  .refine(
    (data) => {
      // Must have either fixed price OR range, not both
      const hasFixed = data.price !== undefined;
      const hasRange = data.minPrice != null && data.maxPrice != null;
      return (hasFixed && !hasRange) || (!hasFixed && hasRange);
    },
    {
      message: 'Enter one price, or a lowest and a highest price',
    }
  )
  .refine(
    (data) => {
      // If range, min must be less than max
      if (data.minPrice != null && data.maxPrice != null) {
        return data.minPrice < data.maxPrice;
      }
      return true;
    },
    { message: 'The lowest price must be below the highest' }
  );

const updatePresetSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  price: z.number().int().min(100).max(1000000).optional(),
  minPrice: rangeBound,
  maxPrice: rangeBound,
  currency: z.string().optional(),
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

/** The user's preset, unless it was deleted and is only kept for past sales. */
async function findPreset(id: string, userId: string) {
  const preset = await prisma.pricePreset.findFirst({
    where: { id, userId, archivedAt: null },
  });

  if (!preset) {
    throw new AppError(404, 'Saved price not found');
  }

  return preset;
}

// GET /api/price-presets - List all price presets for current user
router.get('/', async (req, res) => {
  const user = req.user!;

  const presets = await prisma.pricePreset.findMany({
    where: { userId: user.id, archivedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
  });

  res.json({ presets });
});

// GET /api/price-presets/:id - Get single preset
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;

  res.json(await findPreset(id, user.id));
});

// POST /api/price-presets - Create new preset
router.post('/', async (req, res) => {
  const user = req.user!;
  const data = createPresetSchema.parse(req.body);

  // If setting as default, unset other defaults
  if (data.isDefault) {
    await prisma.pricePreset.updateMany({
      where: { userId: user.id, isDefault: true },
      data: { isDefault: false },
    });
  }

  const preset = await prisma.pricePreset.create({
    data: {
      userId: user.id,
      name: data.name,
      price: data.price || 0, // Default to 0 if using range pricing
      minPrice: data.minPrice,
      maxPrice: data.maxPrice,
      currency: data.currency,
      description: data.description,
      isDefault: data.isDefault,
      sortOrder: data.sortOrder,
    },
  });

  res.status(201).json(preset);
});

// PATCH /api/price-presets/:id - Update preset
router.patch('/:id', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;
  const data = updatePresetSchema.parse(req.body);

  const existing = await findPreset(id, user.id);

  // A price on its own means fixed pricing, so it drops a saved range.
  const isFixed = data.price !== undefined && data.minPrice == null && data.maxPrice == null;
  const range =
    isFixed && existing.minPrice != null
      ? { minPrice: null, maxPrice: null }
      : { minPrice: data.minPrice, maxPrice: data.maxPrice };
  const minPrice = range.minPrice === undefined ? existing.minPrice : range.minPrice;
  const maxPrice = range.maxPrice === undefined ? existing.maxPrice : range.maxPrice;

  if (range.minPrice !== undefined || range.maxPrice !== undefined) {
    if ((minPrice == null) !== (maxPrice == null)) {
      throw new AppError(400, 'Enter a lowest and a highest price');
    }
    if (minPrice != null && maxPrice != null && minPrice >= maxPrice) {
      throw new AppError(400, 'The lowest price must be below the highest');
    }
    if (minPrice == null && (data.price ?? existing.price) < 100) {
      throw new AppError(400, 'Enter a price');
    }
  }

  // Handle default flag
  if (data.isDefault) {
    await prisma.pricePreset.updateMany({
      where: { userId: user.id, isDefault: true, id: { not: id } },
      data: { isDefault: false },
    });
  }

  const updated = await prisma.pricePreset.update({
    where: { id },
    data: {
      ...data,
      ...range,
      // Ranges store no fixed price
      ...(data.minPrice != null && { price: 0 }),
    },
  });

  res.json(updated);
});

// DELETE /api/price-presets/:id - Delete preset
router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  const user = req.user!;

  await findPreset(id, user.id);

  // Check if preset is in use by pending queue items
  const queueCount = await prisma.saleQueue.count({
    where: {
      pricePresetId: id,
      status: { in: ['pending', 'processing'] },
    },
  });

  if (queueCount > 0) {
    throw new AppError(
      400,
      `${queueCount} ${queueCount === 1 ? 'post is' : 'posts are'} still waiting to be listed at this price. It can be deleted after that.`,
      true
    );
  }

  // Check if preset is used by automations with sale queue enabled
  const automationsUsingPreset = await prisma.automation.count({
    where: {
      saleQueuePresetId: id,
      autoAddToSaleQueue: true,
    },
  });

  if (automationsUsingPreset > 0) {
    throw new AppError(
      400,
      `${automationsUsingPreset === 1 ? 'An automation puts' : `${automationsUsingPreset} automations put`} posts up for sale at this price. Change that first.`
    );
  }

  // Past sales point at the preset, so it is archived instead of removed
  const pastSales = await prisma.saleQueue.count({ where: { pricePresetId: id } });

  if (pastSales > 0) {
    await prisma.$transaction([
      prisma.automation.updateMany({
        where: { saleQueuePresetId: id },
        data: { saleQueuePresetId: null },
      }),
      prisma.pricePreset.update({
        where: { id },
        data: { archivedAt: new Date(), isDefault: false },
      }),
    ]);
  } else {
    await prisma.pricePreset.delete({
      where: { id },
    });
  }

  res.status(204).send();
});

export { router as pricePresetsRouter };
