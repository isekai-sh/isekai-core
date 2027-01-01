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
import {
  type AgentKeySettings,
  createAgentKey,
  leaveAgentKey,
  listAgentActivity,
  listAgentKeys,
  listCoverableAccounts,
  listCoveringKeys,
  revokeAgentKey,
  updateAgentKey,
} from '../lib/agent-keys.js';

const router = Router();

const settingsSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    accountIds: z.array(z.string().min(1)).min(1).max(1000),
    permissions: z.array(z.enum(['edit', 'schedule', 'publish', 'automations'])).default([]),
    callsPerMinute: z.number().int().min(1).max(1000).optional(),
    postsPerDay: z.number().int().min(1).max(1000).optional(),
    publishNeedsApproval: z.boolean().optional(),
    expiresAt: z
      .string()
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      .optional(),
  })
  .strict();
const changesSchema = settingsSchema.partial();

const pageSchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// Keys the user manages: their own, or all for an admin
router.get('/', async (req, res) => {
  res.json({ keys: await listAgentKeys(req.user!) });
});

// Accounts a new key can cover
router.get('/accounts', async (req, res) => {
  res.json({ accounts: await listCoverableAccounts(req.user!) });
});

// Other people's keys that cover the user's account
router.get('/covering', async (req, res) => {
  res.json({ keys: await listCoveringKeys(req.user!) });
});

// The answer holds the key itself, which is never shown again
router.post('/', async (req, res) => {
  const settings = settingsSchema.parse(req.body) as AgentKeySettings;
  res.set('Cache-Control', 'no-store');
  res.status(201).json(await createAgentKey(req.user!, settings));
});

router.patch('/:id', async (req, res) => {
  const changes = changesSchema.parse(req.body);
  res.json(await updateAgentKey(req.user!, req.params.id, changes));
});

// Revoke
router.delete('/:id', async (req, res) => {
  await revokeAgentKey(req.user!, req.params.id);
  res.status(204).send();
});

// Take the user's own account out of someone else's key
router.delete('/:id/accounts/me', async (req, res) => {
  await leaveAgentKey(req.user!, req.params.id);
  res.status(204).send();
});

router.get('/:id/activity', async (req, res) => {
  const { cursor, limit } = pageSchema.parse(req.query);
  res.json(await listAgentActivity(req.user!, req.params.id, { cursor, limit: limit! }));
});

export { router as agentKeysRouter };
