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

import { describe, expect, it } from 'vitest';
import { stashUploadTitle } from './stash.js';

describe('stashUploadTitle', () => {
  it('trims ordinary titles and supplies a fallback for blank ones', () => {
    expect(stashUploadTitle('  Artwork  ')).toBe('Artwork');
    expect(stashUploadTitle('  ')).toBe('Untitled');
  });

  it('limits ASCII titles to 50 bytes', () => {
    expect(stashUploadTitle('a'.repeat(60))).toBe('a'.repeat(50));
  });

  it('does not split multibyte characters or exceed the byte limit', () => {
    expect(stashUploadTitle('界'.repeat(20))).toBe('界'.repeat(16));
    expect(stashUploadTitle('a'.repeat(49) + '界')).toBe('a'.repeat(49));
    expect(stashUploadTitle('🎨'.repeat(20))).toBe('🎨'.repeat(12));
  });
});
