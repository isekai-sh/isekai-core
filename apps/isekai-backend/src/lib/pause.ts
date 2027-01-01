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

/** Pausing and resuming everything an account publishes. */
import type { PauseState, ResumeResult } from '@isekai/shared/api';
import { notBuilt } from './not-built.js';

/** Null while posting is not paused. */
export async function getPause(_userId: string): Promise<PauseState | null> {
  return notBuilt('Pausing');
}

/** What pausing until then, or until somebody resumes, would do. Changes nothing. */
export async function previewPause(_userId: string, _until: Date | null): Promise<PauseState> {
  return notBuilt('Pausing');
}

/** Also changes the end of a pause. `until` has to be in the future. */
export async function pausePosting(_userId: string, _until: Date | null): Promise<PauseState> {
  return notBuilt('Pausing');
}

/** Gives overdue posts new times and queues them. Does nothing if posting is not paused. */
export async function resumePosting(_userId: string): Promise<ResumeResult> {
  return notBuilt('Resuming');
}

/** The same new times, for an account that was connected to DeviantArt again. */
export async function spaceOutOverdue(_userId: string): Promise<ResumeResult> {
  return notBuilt('Resuming');
}

/**
 * Throws the 409 `posting_paused`. For Publish now, Retry and agents. The publisher checks again
 * when it takes the post.
 */
export async function assertNotPaused(_userId: string): Promise<void> {
  return notBuilt('Pausing');
}

/** When the held posts would go out, by id. Empty while posting is not paused. */
export async function expectedTimes(_userId: string): Promise<Map<string, Date>> {
  return notBuilt('Pausing');
}
