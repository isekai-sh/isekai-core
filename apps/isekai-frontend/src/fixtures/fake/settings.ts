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

/** What the settings pages keep per account. Made when first asked for. */
interface Kept {
  uploadKeys: Record<string, any>[];
  agentKeys: Record<string, any>[];
  servers: Record<string, any>[];
  recipes: Record<string, any>[];
  runs: Record<string, any>[];
}
const kept = new WeakMap<object, Kept>();

const person = ({ data }: Context) => ({
  id: data.account.id,
  username: data.account.username,
  avatarUrl: null,
});

function settingsOf(context: Context): Kept {
  const { data, now } = context;
  let found = kept.get(data);
  if (found) return found;
  // The first account of the full world has far more of everything than the second
  const many = data.posts.length > 250 ? 8 : data.posts.length > 0 ? 1 : 0;
  const times = <T>(count: number, make: (index: number) => T) =>
    Array.from({ length: count }, (_, index) => make(index));

  const uploadKeys = times(many * 2, (index) => ({
    id: `key-${index + 1}`,
    userId: '',
    name: index === 0 ? 'ComfyUI at home' : `Browser helper on laptop ${index}`,
    keyPrefix: 'isk_abcd',
    lastUsedAt: index % 3 === 2 ? null : inMinutes(-12 - index * 300, now),
    createdAt: inDays(-20 - index, now),
    revokedAt: index % 5 === 4 ? inDays(-2, now) : null,
  }));

  const agentKeys = times(many, (index) =>
    agentKey(context, {
      id: `agent-${index + 1}`,
      name: index === 0 ? 'Claude' : `Claude on another computer ${index}`,
      expiresAt: inDays(index === 2 ? -1 : 85, now),
      state: index === 2 ? 'expired' : index === 3 ? 'revoked' : 'active',
    })
  );

  const servers = many
    ? times(many > 1 ? 3 : 1, (index) => ({
        id: `server-${index + 1}`,
        name: index === 0 ? 'Studio PC' : `Rented GPU ${index}`,
        baseUrl: `http://comfy-${index + 1}.example:8188`,
        enabled: true,
        lastOkAt: inMinutes(index === 1 ? -900 : -1, now),
        unreachableSince: index === 1 ? inMinutes(-900, now) : null,
        lastError: index === 1 ? 'Connection refused' : null,
        createdAt: inDays(-40, now),
        updatedAt: inDays(-40, now),
        _count: { recipes: 2 },
      }))
    : [];
  const recipes = times(many > 1 ? 9 : many, (index) => {
    const server = servers[index % servers.length];
    const mode = (['inventory', 'scheduled_batch', 'manual'] as const)[index % 3];
    return {
      id: `recipe-${index + 1}`,
      name: index === 0 ? 'Portrait refill' : `Landscapes and long evening skies ${index}`,
      description: null,
      connectionId: server.id,
      connection: server,
      enabled: index % 4 !== 3,
      workflowHash: 'hash',
      workflowVersion: 1,
      triggerMode: mode,
      outputPolicy: mode === 'inventory' ? 'direct_to_draft' : 'manual_review',
      lowWatermark: 5,
      targetStock: 10,
      scheduledQuantity: 4,
      scheduleTime: mode === 'scheduled_batch' ? '02:00' : null,
      daysOfWeek: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
      checkIntervalMinutes: 15,
      nextRunAt: mode === 'manual' ? null : inMinutes(40 + index * 30, now),
      pausedAt: index === 1 ? inMinutes(-100, now) : null,
      pauseReason: index === 1 ? 'The last 3 runs failed. Last error: out of memory' : null,
      consecutiveFailures: index === 1 ? 3 : 0,
      nextAttemptAt: null,
      createdAt: inDays(-30, now),
      updatedAt: inDays(-3, now),
      runs: [],
      activeRunCount: index === 0 ? 1 : 0,
    };
  });
  const runs = times(many > 1 ? 60 : many * 3, (index) => {
    const recipe = recipes[index % recipes.length];
    const status = index === 0 ? 'submitted' : index % 7 === 3 ? 'failed' : 'completed';
    return {
      id: `run-${index + 1}`,
      recipeId: recipe.id,
      outputKey: 'output',
      status,
      trigger: 'scheduled',
      workflowVersion: 1,
      attempt: index % 7 === 3 ? 2 : 1,
      comfyPromptId: `prompt-${index + 1}`,
      errorMessage: status === 'failed' ? 'CUDA out of memory while sampling' : null,
      submittedAt: inMinutes(-index * 55 - 2, now),
      completedAt: status === 'submitted' ? null : inMinutes(-index * 55, now),
      createdAt: inMinutes(-index * 55 - 3, now),
      recipe: { name: recipe.name, connection: recipe.connection },
    };
  });

  found = { uploadKeys, agentKeys, servers, recipes, runs };
  kept.set(data, found);
  return found;
}

function agentKey(context: Context, changes: Record<string, unknown>) {
  const { now } = context;
  return {
    id: 'agent-1',
    name: 'Claude',
    creator: person(context),
    permissions: ['edit', 'schedule', 'publish'],
    callsPerMinute: 120,
    postsPerDay: 50,
    publishNeedsApproval: true,
    state: 'active',
    createdAt: inDays(-5, now),
    expiresAt: inDays(85, now),
    lastUsedAt: inMinutes(-20, now),
    revokedAt: null,
    keyPrefix: 'isa_abcd',
    postsUsedToday: 4,
    accounts: [{ ...person(context), optedOutAt: null }],
    ...changes,
  };
}

const byId = <T extends Record<string, any>>(list: T[], id: string): T => {
  const found = list.find((item) => item.id === id);
  if (!found) throw notFound();
  return found;
};
const without = (list: Record<string, any>[], id: string) => {
  list.splice(list.indexOf(byId(list, id)), 1);
};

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
      helper: post
        ? { state: 'connected', lastSeenAt: inMinutes(-3, now) }
        : { state: 'never', lastSeenAt: null },
    });
  },
  'GET /api-keys': (context) => ({ apiKeys: settingsOf(context).uploadKeys }),
  'POST /api-keys': (context) => {
    const { world, body, now } = context;
    const made = {
      id: `new-key-${++world.counter}`,
      userId: '',
      name: body.name,
      keyPrefix: 'isk_only',
      lastUsedAt: null,
      createdAt: now.toISOString(),
      revokedAt: null,
    };
    settingsOf(context).uploadKeys.unshift(made);
    return { ...made, key: 'isk_only_an_example_not_a_real_key_0123456789' };
  },
  'DELETE /api-keys/:id': (context) => {
    byId(settingsOf(context).uploadKeys, context.params.id).revokedAt = context.now.toISOString();
  },
  'DELETE /api-keys/:id/permanent': (context) => {
    without(settingsOf(context).uploadKeys, context.params.id);
  },

  'GET /agent-keys': (context) => ({ keys: settingsOf(context).agentKeys }),
  'POST /agent-keys': (context) => {
    const { world, body, now } = context;
    const { accountIds: _covered, expiresAt, ...fields } = body;
    const made = agentKey(context, {
      ...fields,
      id: `new-agent-${++world.counter}`,
      expiresAt: expiresAt ?? inDays(90, now),
      createdAt: now.toISOString(),
      lastUsedAt: null,
      postsUsedToday: 0,
    });
    settingsOf(context).agentKeys.unshift(made);
    return { ...made, key: 'isa_only_an_example_not_a_real_key_0123456789' };
  },
  'PATCH /agent-keys/:id': (context) => {
    const { accountIds: _covered, ...fields } = context.body;
    return Object.assign(byId(settingsOf(context).agentKeys, context.params.id), fields);
  },
  'GET /agent-keys/accounts': ({ world, data }) => ({
    accounts: (data.account.isAdmin ? world.accounts : [{ account: data.account }]).map(
      ({ account }) => ({ id: account.id, username: account.username, avatarUrl: null })
    ),
  }),
  'GET /agent-keys/covering': (context) => ({
    keys:
      context.data.posts.length > 250
        ? [
            agentKey(context, {
              id: 'agent-of-another',
              name: "kenji's helper",
              creator: { id: 'account-kenji', username: 'kenji', avatarUrl: null },
              permissions: ['edit'],
            }),
          ]
        : [],
  }),
  'GET /agent-keys/:id/activity': ({ data, now }) => ({
    activity: data.posts.slice(0, data.posts.length > 250 ? 30 : 1).map((post, index) => ({
      id: `activity-${index + 1}`,
      tool: index % 2 ? 'search_posts' : 'schedule_posts',
      result: index % 5 === 4 ? 'refused' : 'done',
      message: index % 5 === 4 ? 'The daily limit of posts is used up' : null,
      createdAt: inMinutes(-20 - index * 75, now),
      finishedAt: inMinutes(-20 - index * 75, now),
      accounts: [{ ...person({ data } as Context), postIds: [post.id], refusedPostIds: [] }],
    })),
    nextCursor: null,
  }),
  'DELETE /agent-keys/:id': (context) => {
    const key = byId(settingsOf(context).agentKeys, context.params.id);
    Object.assign(key, { state: 'revoked', revokedAt: context.now.toISOString() });
  },
  'DELETE /agent-keys/:id/accounts/me': () => undefined,

  'GET /agent-requests': ({ data, query, now }) => {
    if (data.posts.length > 250 && data.requests.length === 1) {
      // A history to look at
      const states = ['done', 'refused', 'expired', 'done', 'failed', 'cancelled'] as const;
      data.requests.push(
        ...states.map((state, index) => ({
          ...data.requests[0],
          id: `${data.account.username}-old-${index}`,
          posts: data.posts.slice(index, index + (index === 0 ? 30 : 1)).map(toRow),
          state,
          createdAt: inDays(-index - 1, now),
          expiresAt: inDays(-index, now),
          decidedBy: state === 'expired' ? null : data.account.username,
          text: state === 'failed' ? 'DeviantArt was down' : null,
        }))
      );
    }
    return {
      items: data.requests
        .filter(({ state }) => !query.get('state') || state === query.get('state'))
        .sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting')),
      next: null,
    };
  },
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

  'GET /generation/connections': (context) => ({ connections: settingsOf(context).servers }),
  'POST /generation/connections': (context) => {
    const { body, world, now } = context;
    const at = now.toISOString();
    const server = {
      ...body,
      id: `new-server-${++world.counter}`,
      lastOkAt: null,
      unreachableSince: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
    };
    settingsOf(context).servers.push(server);
    return { connection: server };
  },
  'PATCH /generation/connections/:id': (context) => ({
    connection: Object.assign(byId(settingsOf(context).servers, context.params.id), context.body),
  }),
  'DELETE /generation/connections/:id': (context) => {
    without(settingsOf(context).servers, context.params.id);
  },
  'POST /generation/connections/:id/test': () => ({ ok: true, latencyMs: 24, details: null }),
  'GET /generation/connections/:id/report': ({ now }) => ({
    report: {
      queue: { available: true, running: 1, pending: 0 },
      logs: {
        available: true,
        entries: [{ timestamp: now.toISOString(), message: 'got prompt' }],
      },
    },
  }),
  'GET /generation/recipes': (context) => ({
    recipes: settingsOf(context).recipes,
    availableStock: context.data.posts.filter(({ state }) => state === 'ready').length,
  }),
  'GET /generation/recipes/:id': (context) => ({
    recipe: { ...byId(settingsOf(context).recipes, context.params.id), workflow: {} },
  }),
  'PATCH /generation/recipes/:id': (context) => ({
    recipe: Object.assign(byId(settingsOf(context).recipes, context.params.id), context.body),
  }),
  'POST /generation/recipes/:id/resume': (context) => ({
    recipe: Object.assign(byId(settingsOf(context).recipes, context.params.id), {
      pausedAt: null,
      pauseReason: null,
    }),
  }),
  'POST /generation/recipes/:id/run': () => ({ runs: [] }),
  'DELETE /generation/recipes/:id': (context) => {
    without(settingsOf(context).recipes, context.params.id);
  },
  'GET /generation/runs': (context) => {
    const active = context.query.get('scope') === 'active';
    const runs = settingsOf(context).runs.filter(
      ({ status }) => (status === 'queued' || status === 'submitted') === active
    );
    const from = Number(context.query.get('cursor') ?? 0);
    const limit = Number(context.query.get('limit') ?? 25);
    const more = from + limit < runs.length;
    return {
      runs: runs.slice(from, from + limit),
      hasMore: more,
      nextCursor: more ? String(from + limit) : null,
    };
  },
  'GET /generation/runs/:id/report': ({ params, now }) => ({
    report: {
      runId: params.id,
      promptId: 'prompt-1',
      state: 'completed',
      queuePosition: null,
      connectionName: 'Studio PC',
      events: [
        { type: 'completed', message: 'Finished', timestamp: now.toISOString(), traceback: [] },
      ],
      logs: { available: true, entries: [] },
    },
  }),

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
    return {
      checkedAt: context.now.toISOString(),
      accounts: context.world.accounts.map(({ account }, index) => ({
        id: account.id,
        username: account.username,
        avatarUrl: null,
        needsReauth: index === 1,
        lastValidatedAt: inMinutes(-40, context.now),
        failureCode: index === 1 ? 'invalid_grant' : null,
        failureAt: index === 1 ? inDays(-2, context.now) : null,
        scheduledCount: 14,
        enabledAutomationCount: 2,
      })),
    };
  },
  'PATCH /admin/team/:id': (context) => {
    onlyAdmins(context);
    const { account } = context.world.accounts.find((one) => one.account.id === context.params.id)!;
    account.isAdmin = context.body.role === 'admin';
    return { id: account.id, role: context.body.role };
  },
  'DELETE /admin/team/:id': () => ({ success: true, message: '', cleanup: null }),
};
