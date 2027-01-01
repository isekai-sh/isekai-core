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
import { resumeTimes } from './resume-times.js';

const at = (clock: string, day = 1) => new Date(`2027-01-0${day}T${clock}:00Z`);
const resume = (held: Date[], taken: Date[] = [], resumeAt = at('09:00', 8)) =>
  resumeTimes(held, taken, resumeAt).map((time) => time.toISOString().slice(8, 16));

describe('resumeTimes', () => {
  it('starts after 5 minutes and keeps the gaps, of at least half an hour', () => {
    expect(resume([at('10:00'), at('10:01'), at('14:01')])).toEqual([
      '08T09:05',
      '08T09:35',
      '08T13:35',
    ]);
    expect(resume([])).toEqual([]);
  });

  it('stays half an hour away from everything else, which moves the posts after it too', () => {
    const taken = [at('09:30', 8), at('10:00', 8), at('12:00', 8)];
    expect(resume([at('10:00'), at('11:00')], taken)).toEqual(['08T10:30', '08T11:30']);
    expect(resume([at('10:00'), at('11:10')], taken)).toEqual(['08T10:30', '08T12:30']);
  });

  it('does not wait for days for a gap if something is planned every few minutes', () => {
    const taken = Array.from(
      { length: 2000 },
      (_, index) => new Date(+at('09:00', 8) + index * 9e5)
    );
    expect(resume([at('10:00'), at('10:30')], taken)).toEqual(['08T09:05', '08T09:35']);
  });
});
