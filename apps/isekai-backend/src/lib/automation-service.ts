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

/** Everything people and agents do with automations. The routes and the MCP tools use it. */
import type {
  AutomationInput,
  AutomationRow,
  AutomationUpdate,
  RunNowResult,
} from '@isekai/shared/api';
import type { Prisma } from '../db/index.js';
import { notBuilt } from './not-built.js';

export interface SaveOptions {
  /** Runs first in the transaction of the save. Throwing cancels it. For checks of agent keys. */
  before?: (tx: Prisma.TransactionClient) => Promise<void>;
}

/** Those that are on first, by their next time. */
export async function listAutomations(_userId: string): Promise<AutomationRow[]> {
  return notBuilt('Listing automations');
}

/** Throws a 404 for one that is not of the account. So do all below. */
export async function getAutomation(_userId: string, _id: string): Promise<AutomationRow> {
  return notBuilt('Opening an automation');
}

export async function createAutomation(
  _userId: string,
  _input: AutomationInput,
  _options: SaveOptions = {}
): Promise<AutomationRow> {
  return notBuilt('Creating an automation');
}

/**
 * Replaces the whole automation in one transaction. Times that did not change keep their row and
 * their next run. Throws the 409s `changed` and `automation_busy`.
 */
export async function updateAutomation(
  _userId: string,
  _id: string,
  _input: AutomationUpdate,
  _options: SaveOptions = {}
): Promise<AutomationRow> {
  return notBuilt('Saving an automation');
}

export async function setAutomationOn(
  _userId: string,
  _id: string,
  _on: boolean,
  _options: SaveOptions = {}
): Promise<AutomationRow> {
  return notBuilt('Switching an automation');
}

/** The copy is off. */
export async function duplicateAutomation(_userId: string, _id: string): Promise<AutomationRow> {
  return notBuilt('Duplicating an automation');
}

export async function deleteAutomation(_userId: string, _id: string): Promise<void> {
  return notBuilt('Deleting an automation');
}

export async function dismissNotice(_userId: string, _id: string): Promise<AutomationRow> {
  return notBuilt('Dismissing a notice');
}

/** Only while it is on and posting is not paused. The publisher starts it within a minute. */
export async function runAutomationNow(
  _userId: string,
  _id: string,
  _posts: number
): Promise<RunNowResult> {
  return notBuilt('Running an automation now');
}
