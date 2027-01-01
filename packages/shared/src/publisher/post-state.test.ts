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
import { markFailed, returnToDraft } from './post-state.js';

const unscheduled = { scheduledAt: null, actualPublishAt: null, jitterSeconds: 0 };

describe('post state', () => {
  it('clears the schedule on every return to draft', () => {
    expect(returnToDraft('Queue is down')).toEqual({
      status: 'draft',
      ...unscheduled,
      errorMessage: 'Queue is down',
    });
    expect(returnToDraft(null)).toEqual({ status: 'draft', ...unscheduled, errorMessage: null });
  });

  it('leaves the saved error alone when none is given', () => {
    expect(returnToDraft()).toEqual({ status: 'draft', ...unscheduled });
  });

  it('clears the schedule when a post fails', () => {
    expect(markFailed('Title too long')).toEqual({
      status: 'failed',
      ...unscheduled,
      errorMessage: 'Title too long',
    });
  });
});
