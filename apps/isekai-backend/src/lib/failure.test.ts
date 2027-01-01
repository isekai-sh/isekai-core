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

import { MAY_BE_LIVE_MESSAGE } from '@isekai/shared';
import { describe, expect, it } from 'vitest';
import { describeFailure } from './failure.js';

describe('describeFailure', () => {
  it.each([
    [null, 'No reason was saved', 'retry'],
    [MAY_BE_LIVE_MESSAGE, 'It may already be live', 'answer'],
    ['DeviantArt publish error: 400', 'without a reason (error 400)', 'edit'],
    ['DeviantArt validation error: <html>', 'refused it: <html>', 'edit'],
    ['DeviantArt publish error: 401', 'did not accept the login', 'reconnect'],
    ['DeviantArt permission denied. Check your account.', 'did not allow this', 'reconnect'],
    ['DeviantArt API rate limit exceeded. Please try again later.', 'too many requests', 'retry'],
    ['DeviantArt server error (503). This is temporary.', 'DeviantArt was down', 'retry'],
    ['DeviantArt publish error: 503', 'DeviantArt was down', 'retry'],
    ['fetch failed', 'The connection to DeviantArt failed', 'retry'],
    ['1 of 3 files are live. Retry to publish the rest.', '1 of 3 files are live', 'retry'],
  ])('turns %s into words and a way out', (message, text, fix) => {
    const failure = describeFailure(message);
    expect(failure.text).toContain(text);
    expect(failure.text).not.toMatch(/\.$/);
    expect(failure.fix).toBe(fix);
  });

  it.each([
    ['DeviantArt publish error: 400 - Title is too long', 'title'],
    ['DeviantArt validation error: {"error_description":"Too many tags."}', 'tags'],
    ['DeviantArt validation error: Image dimensions are not supported', 'file'],
    ['DeviantArt validation error: Something else', undefined],
  ])('names the field to change for %s', (message, field) => {
    expect(describeFailure(message)).toMatchObject({ fix: 'edit' });
    expect(describeFailure(message).field).toBe(field);
  });

  it('puts posts that failed for the same cause in one group', () => {
    const group = (message: string) => describeFailure(message).group;
    expect(group('DeviantArt publish error: 503')).toBe(group('DeviantArt server error (500).'));
    expect(group('File "a-1.png" is broken')).toBe(group('File "b-22.png" is broken'));
    expect(group('fetch failed')).not.toBe(group('DeviantArt publish error: 503'));
  });
});
