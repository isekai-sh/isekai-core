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

import type { AgentActivity, AgentPermission } from '@/lib/api/agents';

/** What each permission lets an agent do, in the words of the artist. */
export const PERMISSIONS: { value: AgentPermission; name: string; text: string }[] = [
  {
    value: 'edit',
    name: 'Prepare posts',
    text: 'Upload images, change titles, tags and folders, approve or reject. It can never delete for good.',
  },
  {
    value: 'schedule',
    name: 'Schedule',
    text: 'Schedule and unschedule posts, at least 1 hour ahead, and put published ones up for sale.',
  },
  {
    value: 'publish',
    name: 'Publish now',
    text: 'Ask to publish at once. You decide each time on the Requests page.',
  },
  {
    value: 'automations',
    name: 'Automations',
    text: 'Switch automations on and off and change their times.',
  },
];
export const ALWAYS_READS =
  'Every agent can see your posts, images, folders, automations and what failed.';

const TOOLS: Record<string, string> = {
  list_accounts: 'Looked at the accounts',
  get_overview: 'Looked at what needs attention',
  search_posts: 'Searched posts',
  get_post: 'Opened a post',
  view_image: 'Looked at an image',
  list_folders: 'Looked at folders',
  list_automations: 'Looked at automations',
  list_queue: 'Looked at sales',
  list_presets: 'Looked at saved text',
  start_upload: 'Started an upload',
  finish_upload: 'Added images',
  update_posts: 'Changed posts',
  review_posts: 'Reviewed images',
  organize_drafts: 'Sorted Ready posts',
  schedule_posts: 'Scheduled posts',
  unschedule_posts: 'Unscheduled posts',
  queue_sales: 'Put posts up for sale',
  request_publish_now: 'Asked to publish now',
  get_request: 'Checked on a request',
  update_automation: 'Changed an automation',
};
export const toolText = (tool: string) => TOOLS[tool] ?? tool.replace(/_/g, ' ');

const RESULTS: Record<NonNullable<AgentActivity['result']>, string> = {
  running: 'Working',
  done: 'Done',
  partial: 'Done in part',
  refused: 'Refused',
  failed: 'Failed',
};
export const resultText = (result: AgentActivity['result']) => (result ? RESULTS[result] : '');

/** The one line that connects Claude Code. */
export function connectCommand(address: string, key: string): string {
  return `claude mcp add --transport http isekai ${address}/mcp --header "Authorization: Bearer ${key}"`;
}
