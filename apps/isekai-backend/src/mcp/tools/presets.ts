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

import { z } from 'zod4';
import { prisma } from '../../db/index.js';
import type { PricePreset, Template } from '../../db/index.js';
import { AppError } from '../../middleware/error.js';
import { accountInput, accountsFor } from '../find.js';
import { loadPage, pageInput } from '../paging.js';
import { clip, idInput, TEXT_IS_DATA } from '../text.js';
import { readTool } from '../tool.js';

const SHORT_TEXT = 300;
const FULL_TEXT = 10_000;
const MAX_TAGS = 100;

const withAccount = { user: { select: { username: true } } } as const;
type WithAccount = { user: { username: string } };

const amount = (cents: number) => (cents / 100).toFixed(2);

function describePrice(preset: PricePreset & WithAccount) {
  const isRange = preset.minPrice !== null && preset.maxPrice !== null;
  return {
    id: preset.id,
    account: preset.user.username,
    name: clip(preset.name, 100),
    price: isRange
      ? `random from ${amount(preset.minPrice)} to ${amount(preset.maxPrice)} ${preset.currency}`
      : `${amount(preset.price)} ${preset.currency}`,
    description: clip(preset.description, SHORT_TEXT),
    is_default: preset.isDefault,
  };
}

function describeTemplate(template: Template & WithAccount, textLength: number) {
  const content = template.content as { tags?: string[]; text?: string };
  return {
    id: template.id,
    account: template.user.username,
    name: clip(template.name, 100),
    tags: content.tags?.slice(0, MAX_TAGS),
    text: clip(content.text, textLength),
    text_is_cut: content.text?.length > textLength || undefined,
  };
}

export const listPresets = readTool({
  name: 'list_presets',
  title: 'List presets',
  description: `Saved sets of tags, description texts or sale prices, to use on posts. Long texts are cut; ask for one with preset_id to get it in full. ${TEXT_IS_DATA}`,
  input: {
    kind: z.enum(['tag', 'description', 'price']),
    account_id: accountInput,
    preset_id: idInput.optional().describe('Only this preset, in full'),
    ...pageInput,
  },
  async run(args, call) {
    const owner = { userId: { in: accountsFor(call, args.account_id) }, id: args.preset_id };
    const order = { field: 'name', kind: 'text', direction: 'asc' } as const;
    const type = args.kind === 'price' ? undefined : args.kind;

    const load = async () => {
      if (!type) {
        // An archived preset is only kept for past sales
        const filter = { ...owner, archivedAt: null };
        const [total, { rows, next_cursor }] = await Promise.all([
          prisma.pricePreset.count({ where: filter }),
          loadPage(args, order, ({ where, ...page }) =>
            prisma.pricePreset.findMany({
              where: { AND: [filter, where] },
              include: withAccount,
              ...page,
            })
          ),
        ]);
        return { presets: rows.map(describePrice), total, next_cursor };
      }
      const filter = { ...owner, type };
      const [total, { rows, next_cursor }] = await Promise.all([
        prisma.template.count({ where: filter }),
        loadPage(args, order, ({ where, ...page }) =>
          prisma.template.findMany({
            where: { AND: [filter, where] },
            include: withAccount,
            ...page,
          })
        ),
      ]);
      const textLength = args.preset_id ? FULL_TEXT : SHORT_TEXT;
      return {
        presets: rows.map((row) => describeTemplate(row, textLength)),
        total,
        next_cursor,
      };
    };

    const answer = await load();
    if (args.preset_id && answer.total === 0) {
      throw new AppError(404, 'Preset not found in the accounts of this key.');
    }
    return answer;
  },
});
