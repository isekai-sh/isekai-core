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
import type { AutomationInput, AutomationList } from '@isekai/shared/api';
import { MAX_POSTS, WEEK } from '@isekai/shared/automation-text';
import { z } from 'zod';
import {
  createAutomation,
  deleteAutomation,
  dismissNotice,
  duplicateAutomation,
  getAutomation,
  listAutomations,
  listTiers,
  previewSettings,
  runAutomationNow,
  setAutomationOn,
  updateAutomation,
} from '../lib/automation-service.js';
import { readyLasts } from '../lib/forecast.js';

/** The contract is in packages/shared/src/api/automations.ts. */
const router = Router();

const fill = <T extends z.ZodTypeAny>(value: T) =>
  z.object({ value, replace: z.boolean() }).optional();
const onOff = z.boolean().optional();

/**
 * Only the form. What is wrong with the values is decided by `automationProblems`, in words for
 * people, and the form of the app shows the same.
 */
const inputFields = {
  name: z.string().max(1000),
  on: z.boolean(),
  schedule: z
    .array(
      z.object({
        posts: z.number(),
        times: z.array(z.string().max(20)).max(200).optional(),
        everyMinutes: z.number().optional(),
        days: z.array(z.enum(WEEK as [(typeof WEEK)[number], ...typeof WEEK])),
      })
    )
    .max(200),
  audience: z.discriminatedUnion('type', [
    z.object({ type: z.literal('everyone') }),
    z.object({ type: z.literal('subscribers'), tiers: z.array(z.string()).max(100) }),
  ]),
  takes: z.enum(['oldest', 'newest', 'random']),
  lateByUpTo: z.union([z.literal(0), z.literal(5), z.literal(15), z.literal(30), z.literal(60)]),
  privateOnly: z.boolean(),
  savedPriceId: z.string().max(100).nullable(),
  fillIn: z.object({
    description: fill(z.string()),
    tags: fill(z.array(z.string())),
    folderIds: fill(z.array(z.string().min(1).max(100))),
    matureLevel: fill(z.enum(['moderate', 'strict'])),
    displaySize: fill(z.number()),
  }),
  always: z.object({
    isMature: onOff,
    allowComments: onOff,
    allowDownload: onOff,
    isAiGenerated: onOff,
    noAi: onOff,
    watermark: onOff,
  }),
};
const inputSchema = z.object(inputFields);
const updateSchema = z.object({ ...inputFields, version: z.string().max(100) });
const previewSchema = z.object({ ...inputFields, id: z.string().max(100).optional() });

router.get('/', async (req, res) => {
  const [automations, lasts] = await Promise.all([
    listAutomations(req.user!.id),
    readyLasts(req.user!.id),
  ]);
  res.json({ automations, lasts } satisfies AutomationList);
});

router.post('/', async (req, res) => {
  const input = inputSchema.parse(req.body) as AutomationInput;
  res.status(201).json(await createAutomation(req.user!.id, input));
});

// Before /:id
router.get('/tiers', async (req, res) => {
  res.json({ tiers: await listTiers(req.user!.id) });
});

router.post('/preview', async (req, res) => {
  const input = previewSchema.parse(req.body) as AutomationInput & { id?: string };
  res.json(await previewSettings(req.user!.id, input));
});

router.get('/:id', async (req, res) => {
  res.json(await getAutomation(req.user!.id, req.params.id));
});

router.put('/:id', async (req, res) => {
  const input = updateSchema.parse(req.body) as AutomationInput & { version: string };
  res.json(await updateAutomation(req.user!.id, req.params.id, input));
});

router.delete('/:id', async (req, res) => {
  await deleteAutomation(req.user!.id, req.params.id);
  res.status(204).send();
});

// The wanted state, not "the other one": a page that is out of date turns nothing off
router.post('/:id/state', async (req, res) => {
  const { on } = z.object({ on: z.boolean() }).parse(req.body);
  res.json(await setAutomationOn(req.user!.id, req.params.id, on));
});

router.post('/:id/duplicate', async (req, res) => {
  res.status(201).json(await duplicateAutomation(req.user!.id, req.params.id));
});

router.post('/:id/dismiss-notice', async (req, res) => {
  res.json(await dismissNotice(req.user!.id, req.params.id));
});

router.post('/:id/run', async (req, res) => {
  const { posts } = z.object({ posts: z.number().int().min(1).max(MAX_POSTS) }).parse(req.body);
  res.status(202).json(await runAutomationNow(req.user!.id, req.params.id, posts));
});

export { router as automationsRouter };
