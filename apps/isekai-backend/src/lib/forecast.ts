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

/** What the automations of an account will do, from the same code that the publisher runs. */
import type {
  AutomationBlock,
  AutomationPreview,
  ComingItem,
  ComingUp,
  Lasts,
  PreviewInput,
} from '@isekai/shared/api';
import { notBuilt } from './not-built.js';

/** Posts with a time and planned runs of the account, in the order they go out. */
export async function comingUp(
  _userId: string,
  _range: {
    /** The first day, "2027-01-01" in server time */
    from: string;
    /** 1 to 31 */
    days: number;
  }
): Promise<ComingUp> {
  return notBuilt('The forecast');
}

/** For Home: the next ones, also if they are more than 14 days away. */
export async function nextComingItems(
  _userId: string,
  _count: number
): Promise<{ items: ComingItem[]; lasts: Lasts | null }> {
  return notBuilt('The forecast');
}

/** For the editor, also of what is not saved yet. */
export async function previewAutomation(
  _userId: string,
  _input: PreviewInput
): Promise<Omit<AutomationPreview, 'sentence'>> {
  return notBuilt('The preview of an automation');
}

/** Scheduled posts and planned runs between two times, for GET /posts/times. */
export async function takenTimes(_userId: string, _from: Date, _to: Date): Promise<Date[]> {
  return notBuilt('The forecast');
}

export interface AutomationStatus {
  /** Null while it is off or cannot tell */
  nextAt: string | null;
  /** Null while it is off */
  block: AutomationBlock | null;
  warning: string | null;
}

/** By the id of the automation, all of the account. */
export async function automationStatuses(_userId: string): Promise<Map<string, AutomationStatus>> {
  return notBuilt('The state of automations');
}

/** Automations that are on and cannot post. The app asks for it every 10 seconds. */
export async function countBlockedAutomations(_userId: string): Promise<number> {
  return notBuilt('The state of automations');
}
