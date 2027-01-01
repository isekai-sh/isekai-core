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

import type {
  RetriedSales,
  SaleRow,
  SalesList,
  SalesQuery,
  SellInput,
  SellResult,
} from '@isekai/shared/api';
import { request } from '@/lib/request';
import { json, toQuery } from './query';

export const sales = {
  list: (query: SalesQuery = {}) => request<SalesList>(`/sales${toQuery({ ...query })}`),
  add: (input: SellInput) => request<SellResult>('/sales', json('POST', input)),
  changePrice: (id: string, priceCents: number) =>
    request<SaleRow>(`/sales/${id}`, json('PATCH', { priceCents })),
  retry: (id: string) => request<SaleRow>(`/sales/${id}/retry`, json('POST')),
  retryFailed: () => request<RetriedSales>('/sales/retry-failed', json('POST')),
  remove: (id: string) => request<void>(`/sales/${id}`, json('DELETE')),
};

export interface PricePreset {
  id: string;
  userId: string;
  name: string;
  price: number; // in cents - used for fixed pricing
  minPrice?: number | null; // minimum for random range (in cents)
  maxPrice?: number | null; // maximum for random range (in cents)
  currency: string;
  description?: string;
  isDefault: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePricePresetRequest {
  name: string;
  price?: number; // fixed price (optional if using range)
  minPrice?: number | null; // min for random range, null to clear it
  maxPrice?: number | null; // max for random range, null to clear it
  currency?: string;
  description?: string;
  isDefault?: boolean;
  sortOrder?: number;
}

/** Saved prices */
export const pricePresets = {
  list: () => request<{ presets: PricePreset[] }>('/price-presets'),
  get: (id: string) => request<PricePreset>(`/price-presets/${id}`),
  create: (data: CreatePricePresetRequest) =>
    request<PricePreset>('/price-presets', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  update: (id: string, data: Partial<CreatePricePresetRequest>) =>
    request<PricePreset>(`/price-presets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) => request<void>(`/price-presets/${id}`, { method: 'DELETE' }),
};
