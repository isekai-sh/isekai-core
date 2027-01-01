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

import type { GenerationRecipe, GenerationRunStatus } from '@/lib/api/generation';
import { serverTimeZone, toInputValues } from '@/lib/timezone';
import { describeSchedule } from '@isekai/shared/schedule';

/** "18:30:07" in server time. A time that names no zone is ComfyUI's own and stays as it is. */
export function logClock(timestamp: string | null | undefined): string {
  if (!timestamp) return '--:--:--';
  const time = /(Z|[+-]\d\d:?\d\d)$/.test(timestamp) ? new Date(timestamp) : null;
  if (!time || Number.isNaN(time.getTime())) return timestamp.slice(11, 19);
  const seconds = String(time.getUTCSeconds()).padStart(2, '0');
  return `${toInputValues(time).time}:${seconds}`;
}

const STATUS: Record<GenerationRunStatus, string> = {
  queued: 'Waiting',
  submitted: 'Running',
  completed: 'Done',
  failed: 'Failed',
  timed_out: 'Timed out',
  cancelled: 'Cancelled',
};
export const statusText = (status: GenerationRunStatus) => STATUS[status];

function times({ scheduleTime, daysOfWeek }: GenerationRecipe): string {
  const rule = { type: 'fixed_time', timeOfDay: scheduleTime, daysOfWeek };
  return describeSchedule(rule, serverTimeZone());
}

const images = (count: number) => (count === 1 ? '1 image' : `${count} images`);

/** When a generator runs and what it makes, in one sentence. */
export function recipeSentence(recipe: GenerationRecipe): string {
  const where = recipe.outputPolicy === 'direct_to_draft' ? 'straight to Ready' : 'to Review first';
  const low = `if fewer than ${recipe.lowWatermark} Ready images are left, makes ${images(recipe.targetStock)}`;
  if (recipe.triggerMode === 'inventory') {
    return `Every ${recipe.checkIntervalMinutes} min, ${low}, ${where}.`;
  }
  if (recipe.triggerMode === 'scheduled_inventory') {
    return `${times(recipe)}: ${low}, ${where}.`;
  }
  if (recipe.triggerMode === 'scheduled_batch') {
    return `${times(recipe)}: makes ${images(recipe.scheduledQuantity)}, ${where}.`;
  }
  return `Runs only when you press Generate now. Images go ${where}.`;
}
