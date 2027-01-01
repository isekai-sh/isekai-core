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

/** Settings, Requests, Generate, and what the server says about itself. */
import type { Connections } from '@isekai/shared/api';
import { FIXTURE_TIME_ZONE, inDays, inMinutes, someConnections, toRow } from '../rows';
import { notFound, FakeError, type Context, type Routes } from './server';

function decide(context: Context, state: 'done' | 'refused') {
  const { data, params } = context;
  const request = data.requests.find(({ id }) => id === params.id);
  if (!request) throw notFound();
  if (request.state !== 'waiting') throw new FakeError(409, 'Somebody already decided this.');
  if (state === 'done' && data.pausedSince) {
    throw new FakeError(409, 'Posting is paused. Resume it first.', { code: 'posting_paused' });
  }
  const text = state === 'done' ? 'The posts go out now' : null;
  return Object.assign(request, { state, decidedBy: data.account.username, text });
}

function onlyAdmins({ data }: Context): void {
  if (!data.account.isAdmin) throw new FakeError(403, 'Only admins can do this.');
}

const upload = (now: Date) => ({
  id: 'key-1',
  userId: '',
  name: 'ComfyUI at home',
  keyPrefix: 'isk_abcd',
  lastUsedAt: inMinutes(-12, now),
  createdAt: inDays(-20, now),
  revokedAt: null,
});

export const settingsRoutes: Routes = {
  'GET /config/instance': () => ({
    tier: 'self-hosted',
    productName: 'Isekai',
    timezone: FIXTURE_TIME_ZONE,
  }),
  'GET /config/whitelabel': () => ({
    enabled: false,
    productName: 'Isekai',
    logoUrl: null,
    faviconUrl: null,
    footerText: null,
    supportEmail: null,
  }),
  'GET /config/limits': () => ({
    maxAccounts: 10,
    currentAccounts: 2,
    unlimited: false,
    teamInvitesEnabled: true,
  }),

  'GET /connections': ({ data, now }): Connections => {
    const [post] = data.posts;
    return someConnections({
      lastImage: post ? { at: post.addedAt, post: toRow(post) } : null,
      helper: { state: 'connected', lastSeenAt: inMinutes(-3, now) },
    });
  },
  'GET /api-keys': ({ now }) => ({ apiKeys: [upload(now)] }),
  'POST /api-keys': ({ body, world, now }) => ({
    ...upload(now),
    id: `key-${++world.counter}`,
    name: body.name,
    key: 'isk_only_an_example',
  }),
  'DELETE /api-keys/:id': () => undefined,
  'DELETE /api-keys/:id/permanent': () => undefined,

  'GET /agent-keys': ({ data, now }) => ({
    keys: [
      {
        id: 'agent-1',
        name: 'Claude',
        creator: { id: data.account.id, username: data.account.username, avatarUrl: null },
        permissions: ['edit', 'schedule', 'publish'],
        callsPerMinute: 60,
        postsPerDay: 100,
        publishNeedsApproval: true,
        state: 'active',
        createdAt: inDays(-5, now),
        expiresAt: inDays(85, now),
        lastUsedAt: inMinutes(-20, now),
        revokedAt: null,
        keyPrefix: 'isa_abcd',
        postsUsedToday: 4,
        accounts: [
          {
            id: data.account.id,
            username: data.account.username,
            avatarUrl: null,
            optedOutAt: null,
          },
        ],
      },
    ],
  }),
  'GET /agent-keys/accounts': ({ data }) => ({
    accounts: [{ id: data.account.id, username: data.account.username, avatarUrl: null }],
  }),
  'GET /agent-keys/covering': () => ({ keys: [] }),
  'GET /agent-keys/:id/activity': ({ data, now }) => ({
    activity: [
      {
        id: 'activity-1',
        tool: 'schedule_posts',
        result: 'done',
        message: '4 posts scheduled',
        createdAt: inMinutes(-20, now),
        finishedAt: inMinutes(-20, now),
        accounts: [
          {
            id: data.account.id,
            username: data.account.username,
            avatarUrl: null,
            postIds: data.posts.slice(0, 4).map(({ id }) => id),
            refusedPostIds: [],
          },
        ],
      },
    ],
    nextCursor: null,
  }),
  'DELETE /agent-keys/:id': () => undefined,
  'DELETE /agent-keys/:id/accounts/me': () => undefined,

  'GET /agent-requests': ({ data, query }) => ({
    items: data.requests
      .filter(({ state }) => !query.get('state') || state === query.get('state'))
      .sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting')),
    next: null,
  }),
  'POST /agent-requests/:id/approve': (context) => decide(context, 'done'),
  'POST /agent-requests/:id/refuse': (context) => decide(context, 'refused'),

  'GET /templates': ({ data, query }) => ({
    templates: data.templates.filter(
      ({ type }) => !query.get('type') || type === query.get('type')
    ),
  }),
  'POST /templates': ({ data, body, world, now }) => {
    const at = now.toISOString();
    const text = {
      ...body,
      id: `text-${++world.counter}`,
      userId: '',
      createdAt: at,
      updatedAt: at,
    };
    data.templates.push(text);
    return text;
  },
  'PATCH /templates/:id': ({ data, params, body }) => {
    const text = data.templates.find(({ id }) => id === params.id);
    if (!text) throw notFound();
    return Object.assign(text, body);
  },
  'DELETE /templates/:id': ({ data, params }) => {
    data.templates = data.templates.filter(({ id }) => id !== params.id);
    return undefined;
  },

  'GET /generation/connections': () => ({ connections: [] }),
  'GET /generation/recipes': () => ({ recipes: [], availableStock: 0 }),
  'GET /generation/runs': () => ({ runs: [], hasMore: false, nextCursor: null }),

  'GET /admin/team': (context) => {
    onlyAdmins(context);
    return {
      users: context.world.accounts.map(({ account }) => ({
        id: account.id,
        daUserId: account.id,
        daUsername: account.username,
        daAvatar: null,
        role: account.isAdmin ? 'admin' : 'member',
        createdAt: inDays(-100, context.now),
        lastLoginAt: inDays(-1, context.now),
        mayBeLiveCount: 1,
      })),
    };
  },
  'GET /admin/instance': (context) => {
    onlyAdmins(context);
    return {
      instanceId: null,
      tier: 'self-hosted',
      limits: { maxDaAccounts: 10, currentDaAccounts: 2, unlimited: false },
      stats: { teamMembers: 2, deviations: 640, storageUsedBytes: 12_000_000_000 },
      settings: { teamInvitesEnabled: true, whitelabelEnabled: false },
    };
  },
  'GET /admin/settings': (context) => {
    onlyAdmins(context);
    return { teamInvitesEnabled: true };
  },
  'PATCH /admin/settings': (context) => {
    onlyAdmins(context);
    return context.body;
  },
  'GET /admin/account-health': (context) => {
    onlyAdmins(context);
    return { checkedAt: context.now.toISOString(), accounts: [] };
  },
};
