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

/** "$25.00" */
export function formatPrice(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

/** What a saved price costs: one price, or a range one is picked from. */
export function describePrice(price: {
  price: number;
  minPrice?: number | null;
  maxPrice?: number | null;
  currency: string;
}): string {
  return price.minPrice && price.maxPrice
    ? `${formatPrice(price.minPrice, price.currency)} to ${formatPrice(price.maxPrice, price.currency)}`
    : formatPrice(price.price, price.currency);
}

/** The server takes $1 to $10,000. */
export const isPrice = (cents: number | null): cents is number =>
  cents !== null && cents >= 100 && cents <= 1_000_000;
