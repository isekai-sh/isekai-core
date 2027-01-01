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

import type { Page } from './common.js';
import type { HelperState } from './connections.js';
import type { PostRow } from './posts.js';

export const SALE_STATES = ['waiting', 'listing', 'listed', 'failed'] as const;
export type SaleState = (typeof SALE_STATES)[number];

export interface SaleRow {
  id: string;
  post: PostRow;
  priceCents: number;
  currency: string;
  state: SaleState;
  problem: string | null;
  /** When it reached its state */
  at: string;
}

/** GET /sales */
export interface SalesQuery {
  state?: SaleState;
  cursor?: string;
  limit?: number;
}
export type SalesList = Page<SaleRow> & {
  totals: Record<SaleState, number>;
  helper: HelperState;
};

/** POST /sales: a price or a saved price. `saveAs` saves the price under that name. */
export type SellInput = { postIds: string[]; saveAs?: string } & (
  | { priceCents: number; savedPriceId?: undefined }
  | { savedPriceId: string; priceCents?: undefined }
);
export interface SellResult {
  added: number;
  skipped: { id: string; reason: string }[];
}

/** PATCH /sales/:id -> SaleRow, while waiting or failed. POST /sales/:id/retry -> SaleRow */
export interface SaleChange {
  priceCents: number;
}
/** POST /sales/retry-failed */
export interface RetriedSales {
  retried: number;
}
