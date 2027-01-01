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

import type { Tool } from '../tool.js';
import { getOverview, listAccounts } from './accounts.js';
import { listAutomations } from './automations.js';
import { listFolders } from './folders.js';
import { viewImage } from './images.js';
import { getPost, searchPosts } from './posts.js';
import { listPresets } from './presets.js';
import { listQueue } from './queue.js';

/** Every tool, in the order agents see them. The list is the same for every key. */
export const tools: Tool[] = [
  listAccounts,
  getOverview,
  searchPosts,
  getPost,
  viewImage,
  listFolders,
  listAutomations,
  listQueue,
  listPresets,
];
