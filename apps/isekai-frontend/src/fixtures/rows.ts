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

/**
 * One of everything that the API sends. Tests and the fake API build on these, so that a changed
 * contract fails to compile in one place. No imports with "@/": Vite loads this file too.
 */
import type {
  AgentRequestRow,
  AutomationRow,
  ComingRun,
  ComingUp,
  Connections,
  Home,
  PauseState,
  PostCounts,
  PostDetail,
  PostRow,
  RunRow,
  SaleRow,
  SessionAccount,
} from '@isekai/shared/api';

/** Fri 1 Jan 2027, 18:00 in Jakarta */
export const FIXTURE_NOW = new Date('2027-01-01T11:00:00.000Z');
export const FIXTURE_TIME_ZONE = 'Asia/Jakarta';

/** A time that many minutes after `now` */
export const inMinutes = (minutes: number, now = FIXTURE_NOW) =>
  new Date(now.getTime() + minutes * 60_000).toISOString();
export const inDays = (days: number, now = FIXTURE_NOW) => inMinutes(days * 24 * 60, now);

/** A picture that needs no server */
export function aPicture(text: string, size = 400): string {
  const hue = [...text].reduce((sum, letter) => sum + letter.charCodeAt(0) * 7, 0) % 360;
  // The large ones are upright, as most art is
  const height = size > 400 ? 150 : 100;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 ${height}" width="${size}" height="${(size * height) / 100}"><rect width="100" height="150" fill="hsl(${hue} 35% 30%)"/><circle cx="${20 + (hue % 60)}" cy="35" r="18" fill="hsl(${(hue + 40) % 360} 60% 65%)"/><path d="M0 100 L35 55 L60 80 L80 60 L100 85 V100 Z" fill="hsl(${hue} 40% 15%)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const anAccount = (changes: Partial<SessionAccount> = {}): SessionAccount => ({
  id: 'account-mira',
  username: 'mira',
  picture: null,
  isAdmin: true,
  needsReconnect: false,
  toReview: 0,
  failed: 0,
  ...changes,
});

/** A Ready post with everything a panel shows */
export function aPostDetail(changes: Partial<PostDetail> = {}): PostDetail {
  const title = changes.title ?? 'Moonlit Lantern';
  const id = changes.id ?? 'post-1';
  return {
    id,
    title,
    state: 'ready',
    picture: aPicture(title),
    largePicture: aPicture(title, 1200),
    files: 1,
    isMature: false,
    tags: ['fantasy', 'night'],
    by: null,
    addedAt: inDays(-3),
    keptAt: inDays(-2),
    goesOutAt: null,
    goesOutBy: null,
    expectedAt: null,
    publishedAt: null,
    url: null,
    audience: null,
    lookedAt: true,
    privateCopy: false,
    inSales: null,
    trashUntil: null,
    check: null,
    problem: null,
    description: 'A lantern in the fog.',
    folderIds: [],
    matureLevel: null,
    allowComments: true,
    allowDownload: false,
    isAiGenerated: true,
    noAi: false,
    watermark: false,
    displaySize: 0,
    onePostPerFile: false,
    tries: 0,
    fileList: [
      {
        id: `${id}-file`,
        name: `${title}.png`,
        picture: aPicture(title),
        original: aPicture(title, 1200),
        isVideo: false,
        width: 1200,
        height: 1200,
        bytes: 2_400_000,
        state: 'waiting',
        url: null,
      },
    ],
    canEdit: true,
    cannotEditReason: null,
    version: '1',
    ...changes,
  };
}

const ROW_KEYS = [
  ...['id', 'title', 'state', 'picture', 'largePicture', 'files', 'isMature', 'tags', 'by'],
  ...['addedAt', 'keptAt', 'goesOutAt', 'goesOutBy', 'expectedAt', 'publishedAt', 'url'],
  ...['audience', 'lookedAt', 'privateCopy', 'inSales', 'trashUntil', 'check', 'problem'],
];
/** What a list shows of a post */
export const toRow = (post: PostDetail): PostRow =>
  Object.fromEntries(
    Object.entries(post).filter(([key]) => ROW_KEYS.includes(key))
  ) as unknown as PostRow;

export const aPost = (changes: Partial<PostRow> = {}): PostRow => toRow(aPostDetail(changes));

/** Posts in the other states, for the sentences and the panel */
export const aScheduledPost = (changes: Partial<PostRow> = {}) =>
  aPost({
    state: 'scheduled',
    by: { type: 'you' },
    goesOutAt: inMinutes(90),
    goesOutBy: inMinutes(90),
    ...changes,
  });
export const aPublishedPost = (changes: Partial<PostRow> = {}) =>
  aPost({
    state: 'published',
    largePicture: null,
    by: { type: 'automation', id: 'automation-1', name: 'Daily gallery' },
    publishedAt: inMinutes(-150),
    url: 'https://www.deviantart.com/mira/art/Example-1',
    ...changes,
  });
export const aFailedPost = (changes: Partial<PostRow> = {}) =>
  aPost({
    state: 'failed',
    problem: {
      text: 'DeviantArt wants fewer tags',
      fix: 'edit',
      field: 'tags',
      group: 'tags',
      at: inMinutes(-291),
    },
    ...changes,
  });

export const someCounts = (changes: Partial<PostCounts> = {}): PostCounts => {
  const none = { total: 0, newest: null };
  return {
    review: none,
    ready: none,
    coming: none,
    published: none,
    failed: none,
    trash: none,
    unchecked: 0,
    paused: null,
    blockedAutomations: 0,
    ...changes,
  };
};

export const aPause = (changes: Partial<PauseState> = {}): PauseState => ({
  since: inMinutes(-60),
  until: null,
  waiting: 14,
  firstAt: inMinutes(5),
  lastAt: inDays(13),
  ...changes,
});

export const aRun = (changes: Partial<RunRow> = {}): RunRow => ({
  id: 'run-1',
  automation: { id: 'automation-1', name: 'Daily gallery' },
  plannedFor: inMinutes(-150),
  plannedUntil: null,
  missed: 0,
  wanted: 1,
  taken: 1,
  wentOut: 1,
  failed: 0,
  onTheWay: 0,
  outcome: 'done',
  reason: null,
  manual: false,
  detailed: true,
  sample: [aPublishedPost()],
  ...changes,
});

export const aComingRun = (changes: Partial<ComingRun> = {}): ComingRun => ({
  type: 'run',
  at: inMinutes(150),
  lateByUpTo: 0,
  automation: { id: 'automation-1', name: 'Daily gallery' },
  audience: null,
  wanted: 1,
  available: 1,
  takes: 'oldest',
  likely: [{ id: 'post-1', title: 'Moonlit Lantern', picture: aPicture('Moonlit Lantern') }],
  blocked: null,
  ...changes,
});

export const anAutomation = (changes: Partial<AutomationRow> = {}): AutomationRow => ({
  id: 'automation-1',
  name: 'Daily gallery',
  on: true,
  schedule: [{ posts: 1, times: ['10:30', '15:30', '20:30'], days: [] }],
  audience: { type: 'everyone' },
  takes: 'oldest',
  lateByUpTo: 0,
  privateOnly: false,
  savedPriceId: null,
  fillIn: {},
  always: {},
  sentence: '3 posts a day, at 10:30, 15:30 and 20:30. Oldest first.',
  block: null,
  warning: null,
  nextAt: inMinutes(150),
  last: aRun(),
  notice: null,
  version: '1',
  ...changes,
});

export const aSale = (changes: Partial<SaleRow> = {}): SaleRow => ({
  id: 'sale-1',
  post: aPublishedPost({ inSales: 'waiting' }),
  priceCents: 2500,
  currency: 'USD',
  state: 'waiting',
  problem: null,
  at: inMinutes(-30),
  ...changes,
});

export const aRequest = (changes: Partial<AgentRequestRow> = {}): AgentRequestRow => ({
  id: 'request-1',
  agentName: 'Claude',
  posts: [aPost()],
  state: 'waiting',
  createdAt: inMinutes(-20),
  expiresAt: inDays(1),
  decidedBy: null,
  text: null,
  ...changes,
});

export const someComingUp = (changes: Partial<ComingUp> = {}): ComingUp => ({
  from: '2027-01-01',
  to: '2027-01-14',
  items: [{ type: 'post', at: inMinutes(90), post: aScheduledPost() }, aComingRun()],
  waitingForHelper: [],
  lasts: { left: 87, perDay: 3, until: inDays(29) },
  pause: null,
  ...changes,
});

export const aHome = (changes: Partial<Home> = {}): Home => ({
  needsYou: [],
  comingUp: someComingUp().items,
  lasts: someComingUp().lasts,
  wentOut: { total: 1, posts: [aPublishedPost()] },
  week: [4, 6, 3, 5, 6, 4, 1].map((count, index) => ({
    day: inDays(index - 6).slice(0, 10),
    count,
  })),
  isNew: false,
  missing: [],
  ...changes,
});

export const someConnections = (changes: Partial<Connections> = {}): Connections => ({
  uploadAddress: 'https://isekai.example',
  helper: { state: 'connected', lastSeenAt: inMinutes(-3) },
  lastImage: null,
  ...changes,
});
