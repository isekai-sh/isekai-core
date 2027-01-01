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

/** Parsing for on/off settings taken from the environment. */

/**
 * Accepts true, false, 1 and 0 in any case, ignoring surrounding spaces. Returns undefined for a
 * missing or empty value, so the caller applies its default. Anything else throws.
 */
export function parseBoolean(name: string, raw: string | undefined): boolean | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`${name} must be true, false, 1 or 0 (got "${raw}")`);
}

/** Reads an on/off setting from process.env. */
export function envFlag(name: string, defaultValue: boolean): boolean {
  return parseBoolean(name, process.env[name]) ?? defaultValue;
}
