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

import { describe, expect, it } from 'vitest';
import { describeFailure } from './failure-reason';

describe('describeFailure', () => {
  it.each([
    [null, 'No reason was saved'],
    ['DeviantArt publish error: 400 - Title is too long', 'refused it: Title is too long. Edit it'],
    [
      'DeviantArt validation error: {"error":"invalid_request","error_description":"Bad tags."}',
      'refused it: Bad tags. Edit it',
    ],
    ['DeviantArt validation error: <html>', 'refused it: <html>. Edit it'],
    ['DeviantArt publish error: 400', 'refused it (error 400)'],
    ['DeviantArt publish error: 401', 'Reconnect your account'],
    ['DeviantArt permission denied. Check your account permissions.', 'did not allow this'],
    ['DeviantArt API rate limit exceeded. Please try again later.', 'too many requests'],
    ['DeviantArt server error (503). This is temporary.', 'problem on its side'],
    ['DeviantArt publish error: 503', 'problem on its side'],
    ['fetch failed', 'The connection failed'],
    ['1 of 3 files are live. Retry to publish the rest.', '1 of 3 files are live.'],
  ])('turns %s into words', (errorMessage, expected) => {
    expect(describeFailure(errorMessage)).toContain(expected);
  });
});
