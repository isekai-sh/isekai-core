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

/** Two accounts with enough of everything to fill each page. */
import type {
  AgentRequestRow,
  AutomationRow,
  PauseState,
  PostDetail,
  RunRow,
  SaleRow,
  SessionAccount,
} from '@isekai/shared/api';
import type { DeviantArtGalleryFolder, Template } from '@isekai/shared';
import {
  aFailedPost,
  anAccount,
  anAutomation,
  aPostDetail,
  aPublishedPost,
  aRequest,
  aRun,
  aSale,
  inDays,
  inMinutes,
  toRow,
} from './rows';

/**
 * `full`: something of everything. `empty`: signed in, but nothing there. `new`: the same, and
 * never anything added. `busy`: as much as an account has after a year. `paused` and `reconnect`: full, in that state. `slow` answers after 2 s,
 * `failing` answers every request about the account with an error.
 */
export const SCENARIOS = [
  'full',
  'empty',
  'new',
  'paused',
  'busy',
  'reconnect',
  'slow',
  'failing',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface AccountData {
  account: SessionAccount;
  posts: PostDetail[];
  automations: AutomationRow[];
  runs: RunRow[];
  sales: SaleRow[];
  requests: AgentRequestRow[];
  folders: DeviantArtGalleryFolder[];
  templates: Template[];
  prices: { id: string; name: string; price: number; currency: string; isDefault: boolean }[];
  /** Posts by the upload they came with */
  uploads: Map<string, string>;
  /** What was rejected, and from where */
  trashedFrom: Map<string, 'review' | 'ready'>;
  pausedUntil: PauseState['until'];
  pausedSince: string | null;
}

export interface World {
  scenario: Scenario;
  accounts: AccountData[];
  /** Ids of accounts */
  signedOut: Set<string>;
  /** For ids of what is created */
  counter: number;
}

const FIRST = ['Moonlit', 'Ember', 'Golden', 'Silent', 'Crystal', 'Hidden', 'Crimson', 'Misty'];
const SECOND = ['Lantern', 'Ridge', 'Harbor', 'Forest', 'Spire', 'Garden', 'Voyage'];

function emptyAccount(account: SessionAccount): AccountData {
  return {
    account,
    posts: [],
    automations: [],
    runs: [],
    sales: [],
    requests: [],
    folders: [],
    templates: [],
    prices: [],
    uploads: new Map(),
    trashedFrom: new Map(),
    pausedUntil: null,
    pausedSince: null,
  };
}

function fullAccount(account: SessionAccount, now: Date, scale: number): AccountData {
  const prefix = account.username;
  const posts: PostDetail[] = [];
  const add = (count: number, build: (index: number) => Partial<PostDetail>) => {
    for (let index = 0; index < count; index++) {
      const number = posts.length;
      posts.push(
        aPostDetail({
          id: `${prefix}-${number + 1}`,
          title: `${FIRST[number % FIRST.length]} ${SECOND[number % SECOND.length]}`,
          addedAt: inMinutes(-number * 37, now),
          keptAt: inMinutes(-number * 37 + 10, now),
          ...build(index),
        })
      );
    }
  };
  const gallery = { type: 'automation', id: `${prefix}-a1`, name: 'Daily gallery' } as const;

  add(60 * scale, (index) => ({
    state: 'review',
    keptAt: null,
    lookedAt: false,
    check: index % 9 === 4 ? { passed: false, reasons: ['A hand has six fingers'] } : null,
  }));
  add(55 * scale, (index) => ({ lookedAt: index % 4 !== 0, isMature: index % 10 === 3 }));
  add(2, () => ({ privateCopy: true }));
  add(12 * scale, (index) => {
    const at = inMinutes(90 + index * 420, now);
    return {
      state: 'scheduled',
      by: index % 3 === 0 ? { type: 'agent', name: 'Claude' } : { type: 'you' },
      goesOutAt: at,
      goesOutBy: at,
    };
  });
  add(1, () => ({
    state: 'sending',
    goesOutAt: inMinutes(-1, now),
    goesOutBy: inMinutes(-1, now),
  }));
  add(2, () => ({ state: 'waiting_helper', audience: { tiers: ['Tall'] } }));
  add(35 * scale, (index) => ({
    ...aPublishedPost({
      publishedAt: inMinutes(-60 - index * 170, now),
      by: index % 2 ? gallery : { type: 'you' },
    }),
    id: `${prefix}-${posts.length + 1}`,
    title: `${FIRST[posts.length % FIRST.length]} ${SECOND[posts.length % SECOND.length]}`,
    picture: index > 20 ? null : aPostDetail({ title: `${index}` }).picture,
    canEdit: false,
    cannotEditReason: 'It is published. Change it on DeviantArt.',
  }));
  add(3, () => ({
    state: 'failed',
    tries: 3,
    problem: {
      text: 'DeviantArt was down',
      fix: 'retry',
      group: 'outage',
      at: inMinutes(-200, now),
    },
  }));
  add(1, () => ({
    state: 'failed',
    tags: Array.from({ length: 31 }, (_, index) => `tag${index + 1}`),
    problem: { ...aFailedPost().problem!, at: inMinutes(-291, now) },
  }));
  add(1, () => {
    const post = aPostDetail({ id: `${prefix}-${posts.length + 1}` });
    return {
      state: 'failed',
      canEdit: false,
      cannotEditReason: 'It may already be live. Answer that first.',
      fileList: [{ ...post.fileList[0], state: 'unknown' }],
      problem: {
        text: 'It may already be live',
        fix: 'answer',
        group: 'may_be_live',
        at: inMinutes(-90, now),
      },
    };
  });
  add(4, () => ({ state: 'trash', trashUntil: inDays(5, now) }));

  const rows = (state: PostDetail['state'], count: number) =>
    posts
      .filter((post) => post.state === state)
      .slice(0, count)
      .map(toRow);

  return {
    account,
    posts,
    automations: [
      anAutomation({ id: `${prefix}-a1`, nextAt: inMinutes(150, now), last: null }),
      anAutomation({
        id: `${prefix}-a2`,
        name: 'Friday for Tall',
        schedule: [{ posts: 5, times: ['11:00'], days: ['friday'] }],
        audience: { type: 'subscribers', tiers: ['Tall'] },
        takes: 'newest',
        sentence: '5 posts for subscribers of Tall every Friday at 11:00. Newest first.',
        block: {
          reason: 'helper_silent',
          text: 'Cannot post: browser helper not seen for 6 days',
          fix: 'helper',
        },
        nextAt: inDays(6, now),
        last: null,
      }),
      anAutomation({
        id: `${prefix}-a3`,
        name: 'Old set',
        on: false,
        takes: 'random',
        sentence: '3 posts a day, at 10:30, 15:30 and 20:30. In random order.',
        notice:
          'Was "3 a day" starting at midnight. Now at 10:30, 15:30 and 20:30. Change the times if you like.',
        nextAt: null,
        last: null,
      }),
    ],
    runs: [
      aRun({
        id: `${prefix}-r1`,
        automation: gallery,
        plannedFor: inMinutes(-150, now),
        sample: rows('published', 1),
      }),
      aRun({
        id: `${prefix}-r2`,
        automation: { id: `${prefix}-a2`, name: 'Friday for Tall' },
        plannedFor: inDays(-1, now),
        wanted: 5,
        taken: 0,
        wentOut: 0,
        outcome: 'nothing',
        reason: { code: 'no_images', text: 'No Ready images were left.' },
        sample: [],
      }),
      aRun({
        id: `${prefix}-r3`,
        automation: gallery,
        plannedFor: inDays(-2, now),
        plannedUntil: inMinutes(-2 * 24 * 60 + 250, now),
        missed: 4,
        taken: 0,
        wentOut: 0,
        outcome: 'missed',
        reason: { code: 'server_off', text: 'The server was off.' },
        sample: [],
      }),
      aRun({
        id: `${prefix}-r4`,
        automation: gallery,
        plannedFor: inDays(-9, now),
        detailed: false,
        sample: [],
      }),
    ],
    sales: rows('published', 6).map((post, index) => {
      const state = (['waiting', 'waiting', 'listing', 'listed', 'listed', 'failed'] as const)[
        index
      ];
      posts.find(({ id }) => id === post.id)!.inSales = state;
      return aSale({
        id: `${prefix}-s${index + 1}`,
        post: { ...post, inSales: state },
        state,
        problem: state === 'failed' ? 'DeviantArt did not show the price field' : null,
        at: inMinutes(-30 - index * 45, now),
      });
    }),
    requests: [
      aRequest({
        id: `${prefix}-q1`,
        posts: rows('ready', 2),
        createdAt: inMinutes(-20, now),
        expiresAt: inDays(1, now),
      }),
    ],
    folders: Array.from({ length: 60 }, (_, index) => ({
      folderid: `${prefix}-f${index + 1}`,
      parent: null,
      name: index === 0 ? 'Featured' : `${SECOND[index % SECOND.length]} ${index}`,
      description: '',
      size: (index * 7) % 40,
    })),
    templates: [
      savedText(`${prefix}-t1`, 'tag', 'Forest', { tags: ['forest', 'fantasy', 'green'] }, now),
      savedText(`${prefix}-t2`, 'description', 'Thanks', { text: 'Thank you for looking!' }, now),
    ],
    prices: [
      { id: `${prefix}-p1`, name: 'Standard', price: 2500, currency: 'USD', isDefault: true },
    ],
    uploads: new Map(),
    trashedFrom: new Map(),
    pausedUntil: null,
    pausedSince: null,
  };
}

/** Every kind of problem, automations that post all day, and runs without enough images. */
function makeBusy(data: AccountData, now: Date): void {
  const everyHalfHour = Array.from(
    { length: 24 },
    (_, hour) => `${String(hour).padStart(2, '0')}:30`
  );
  data.automations.push(
    anAutomation({
      id: 'busy-a1',
      name: 'Random all day',
      schedule: [{ posts: 2, times: everyHalfHour, days: [] }],
      takes: 'random',
      sentence: '48 posts a day, at 24 times. In random order.',
      nextAt: inMinutes(30, now),
      last: null,
    }),
    anAutomation({
      id: 'busy-a2',
      name: 'Evening set with a rather long name that has to fit somewhere',
      schedule: [{ posts: 8, times: ['21:00'], days: [] }],
      lateByUpTo: 15,
      audience: { type: 'subscribers', tiers: ['Tall', 'Grande'] },
      sentence: '8 posts for subscribers of Tall and Grande every day at 21:00. Oldest first.',
      nextAt: inMinutes(180, now),
      last: null,
    })
  );
  const ready = data.posts.filter(({ state }) => state === 'ready');
  const causes = [
    ['DeviantArt was down', 'retry', undefined],
    ['DeviantArt does not take this file', 'edit', 'file'],
    ['The title is too long', 'edit', 'title'],
    ['DeviantArt asks for a mature level', 'edit', undefined],
  ] as const;
  causes.forEach(([text, fix, field], cause) => {
    for (const post of ready.slice(cause * 12, cause * 12 + (cause === 0 ? 12 : cause))) {
      const at = inMinutes(-60 * (cause + 1), now);
      Object.assign(post, { state: 'failed', problem: { text, fix, field, group: text, at } });
    }
  });
  ready[200].title =
    'A very long title with Umlauts äöü and without any sensible place to break_it_up';
  for (const agentName of ['Claude', 'Codex at home', 'Night shift', 'Another one']) {
    const posts = ready.slice(300, 300 + agentName.length).map(toRow);
    const id = `busy-${agentName}`;
    data.requests.push(aRequest({ id, agentName, posts, expiresAt: inDays(1, now) }));
  }
}

const savedText = (
  id: string,
  type: Template['type'],
  name: string,
  content: Template['content'],
  now: Date
): Template => ({
  id,
  userId: '',
  type,
  name,
  content,
  createdAt: inDays(-30, now),
  updatedAt: inDays(-30, now),
});

export function createWorld(scenario: Scenario, now: Date): World {
  const mira = anAccount({ needsReconnect: scenario === 'reconnect' });
  const kenji = anAccount({ id: 'account-kenji', username: 'kenji', isAdmin: false });
  const isFull = scenario !== 'empty' && scenario !== 'new';
  const accounts = isFull
    ? [fullAccount(mira, now, scenario === 'busy' ? 20 : 3), fullAccount(kenji, now, 1)]
    : [emptyAccount(mira), emptyAccount(kenji)];
  if (scenario === 'busy') makeBusy(accounts[0], now);
  if (scenario === 'paused') {
    accounts[0].pausedSince = inMinutes(-60, now);
    accounts[0].pausedUntil = inDays(7, now);
  }
  return { scenario, accounts, signedOut: new Set(), counter: 0 };
}
