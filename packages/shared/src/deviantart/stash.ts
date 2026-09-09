/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

/** Match the UTF-8 byte limit used by the Sta.sh upload endpoint. */
export function stashUploadTitle(title: string): string {
  let result = '';
  let byteLength = 0;
  for (const character of title.trim()) {
    const bytes = Buffer.byteLength(character, 'utf8');
    if (byteLength + bytes > 50) break;
    result += character;
    byteLength += bytes;
  }
  return result || 'Untitled';
}
