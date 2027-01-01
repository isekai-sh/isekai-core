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

/**
 * How long a browser helper holds a sale job. A helper that crashed or was closed loses it after
 * this, so nothing is stuck and nothing is done by two helpers at once.
 */
export const SALE_LEASE_MS = 30 * 60 * 1000;
export const SALE_MAX_ATTEMPTS = 3;

/** For a `where`: held by nobody any more. */
export const leaseExpired = (now = Date.now()) => [
  { lockedAt: null },
  { lockedAt: { lt: new Date(now - SALE_LEASE_MS) } },
];

/** For a `where`: still held. */
export const leaseHeld = (now = Date.now()) => ({ gte: new Date(now - SALE_LEASE_MS) });
