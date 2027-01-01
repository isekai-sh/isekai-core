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
 * What an agent key may do right now. Every MCP tool runs inside `runAgentCall`, which checks
 * the key, limits it and writes the activity log, so no tool can skip one of them.
 */

import { createHash, randomBytes } from 'crypto';
import { prisma } from '../db/index.js';
import type { AgentCallResult, AgentPermission, Prisma } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { afterCommit } from './after-commit.js';

const KEY_PREFIX = 'isa_'; // API keys start with isk_, so neither kind passes for the other
const KEY_FORMAT = /^isa_[a-f0-9]{64}$/;
const MINUTE_MS = 60_000;
const MAX_MESSAGE_LENGTH = 500;

/** The key is shown once. Only its hash is stored. */
export function generateAgentKey() {
  const key = KEY_PREFIX + randomBytes(32).toString('hex');
  return { key, hash: hashAgentKey(key), prefix: key.slice(0, 12) };
}

function hashAgentKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** The calendar day on the server's clock, the way a DATE column holds it. */
export function serverDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

/** The same words for a post of another account and one that does not exist. */
export const POST_NOT_FOUND =
  'Post not found in the accounts of this key. Use search_posts to find it.';

export type RefusalReason =
  | 'key_invalid'
  | 'missing_permission'
  | 'account_not_covered'
  | 'call_limit'
  | 'daily_limit';

/** The key does not allow this. The message tells the agent what to do next. */
export class AgentRefusal extends AppError {
  constructor(
    public reason: RefusalReason,
    message: string,
    public retryAfterSeconds?: number
  ) {
    super(reason === 'call_limit' || reason === 'daily_limit' ? 429 : 403, message);
    this.name = 'Agent Refused';
  }
}

export interface Agent {
  keyId: string;
  name: string;
  creatorId: string;
  permissions: AgentPermission[];
  /** The accounts it covers now. An empty list covers nothing. */
  accountIds: string[];
  callsPerMinute: number;
  postsPerDay: number;
  publishNeedsApproval: boolean;
}

export async function isInstanceAdmin(
  deviantartId: string,
  db: Prisma.TransactionClient = prisma
): Promise<boolean> {
  const member = await db.instanceUser.findUnique({
    where: { daUserId: deviantartId },
    select: { role: true },
  });
  return member?.role === 'admin';
}

/** A working key, or null if it is unknown, revoked or expired. */
async function loadAgent(
  where: Prisma.AgentKeyWhereUniqueInput,
  db: Prisma.TransactionClient = prisma
): Promise<Agent | null> {
  const key = await db.agentKey.findUnique({
    where,
    include: {
      creator: { select: { deviantartId: true } },
      accounts: { where: { optedOutAt: null }, orderBy: { userId: 'asc' } },
    },
  });
  if (!key || key.revokedAt || key.expiresAt <= new Date()) return null;

  // Asked again each time: someone who is no longer an admin keeps only their own account
  const coversOthers = await isInstanceAdmin(key.creator.deviantartId, db);
  return {
    keyId: key.id,
    name: key.name,
    creatorId: key.userId,
    permissions: key.permissions,
    accountIds: key.accounts
      .map((account) => account.userId)
      .filter((userId) => coversOthers || userId === key.userId),
    callsPerMinute: key.callsPerMinute,
    postsPerDay: key.postsPerDay,
    publishNeedsApproval: key.publishNeedsApproval,
  };
}

/** Sign in with a raw key. Null says nothing about why, and neither may the answer. */
export async function authenticateAgent(rawKey: string): Promise<Agent | null> {
  if (!KEY_FORMAT.test(rawKey)) return null;
  const agent = await loadAgent({ keyHash: hashAgentKey(rawKey) });
  if (!agent) return null;

  // Once a minute is enough to show when a key was last used
  const now = new Date();
  prisma.agentKey
    .updateMany({
      where: {
        id: agent.keyId,
        OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - MINUTE_MS) } }],
      },
      data: { lastUsedAt: now },
    })
    .catch((error) => console.error('[Agent] Could not save when a key was used:', error));
  return agent;
}

function assertPermission(agent: Agent, permission: AgentPermission | null) {
  if (permission && !agent.permissions.includes(permission)) {
    throw new AgentRefusal(
      'missing_permission',
      `This key does not have the "${permission}" permission. Ask the person who created it to allow that in Isekai.`
    );
  }
}

function assertAccount(agent: Agent, accountId: string) {
  if (!agent.accountIds.includes(accountId)) {
    throw new AgentRefusal(
      'account_not_covered',
      'This key does not cover that account. Use list_accounts to see the ones it covers.'
    );
  }
}

/**
 * Check a key again inside a transaction, and keep it as it is until that ends. For work that
 * a person may have stopped meanwhile, such as creating or carrying out an approval request.
 */
export async function assertStillAllowed(
  tx: Prisma.TransactionClient,
  keyId: string,
  { permission, accountId }: { permission: AgentPermission; accountId: string }
): Promise<Agent> {
  await tx.$queryRaw`SELECT "id" FROM "agent_keys" WHERE "id" = ${keyId} FOR SHARE`;
  const agent = await loadAgent({ id: keyId }, tx);
  if (!agent) throw keyInvalid();
  assertPermission(agent, permission);
  assertAccount(agent, accountId);
  return agent;
}

const keyInvalid = () =>
  new AgentRefusal('key_invalid', 'This key has expired or was revoked. Ask for a new one.');

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** When each key made its calls of the last minute. One API process serves an instance. */
const recentCalls = new Map<string, { times: number[]; isLogged: boolean }>();

/** Count a call. Returns the seconds to wait if the key has used up its minute. */
function countCall(agent: Agent): { waitSeconds: number; isFirst: boolean } | null {
  const now = Date.now();
  const recent = recentCalls.get(agent.keyId) ?? { times: [], isLogged: false };
  recentCalls.set(agent.keyId, recent);
  recent.times = recent.times.filter((time) => time > now - MINUTE_MS);

  if (recent.times.length >= agent.callsPerMinute) {
    const isFirst = !recent.isLogged;
    recent.isLogged = true;
    const nextFree = recent.times[recent.times.length - agent.callsPerMinute] + MINUTE_MS;
    return { waitSeconds: Math.max(1, Math.ceil((nextFree - now) / 1000)), isFirst };
  }
  recent.times.push(now);
  recent.isLogged = false;
  return null;
}

/**
 * Schedule or publish one post within the key's daily limit. The place is given back if the
 * work fails. Also for a publish request that a person approves, which is no call of the agent.
 */
export async function withDailyPost<T>(keyId: string, work: () => Promise<T>): Promise<T> {
  const day = serverDay();
  await prisma.agentKey.updateMany({
    where: { id: keyId, OR: [{ postsUsedOn: null }, { postsUsedOn: { lt: day } }] },
    data: { postsUsed: 0, postsUsedOn: day },
  });
  const taken = await prisma.agentKey.updateMany({
    where: {
      id: keyId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
      postsUsed: { lt: prisma.agentKey.fields.postsPerDay },
    },
    data: { postsUsed: { increment: 1 } },
  });
  if (taken.count === 0) {
    const agent = await loadAgent({ id: keyId });
    if (!agent) throw keyInvalid();
    throw new AgentRefusal(
      'daily_limit',
      `This key may schedule or publish ${agent.postsPerDay} posts a day and has used them all. It can go on after midnight, server time.`
    );
  }

  try {
    return await work();
  } catch (error) {
    await afterCommit('give back a post of an agent limit', () =>
      prisma.agentKey.updateMany({
        where: { id: keyId, postsUsedOn: day, postsUsed: { gt: 0 } },
        data: { postsUsed: { decrement: 1 } },
      })
    );
    throw error;
  }
}

/** The same for work that publishes several posts together or none of them. */
export function withDailyPosts<T>(
  keyId: string,
  count: number,
  work: () => Promise<T>
): Promise<T> {
  if (count === 0) return work();
  return withDailyPost(keyId, () => withDailyPosts(keyId, count - 1, work));
}

// ---------------------------------------------------------------------------
// Calls and the activity log
// ---------------------------------------------------------------------------

interface Outcome {
  result: AgentCallResult;
  message: string | null;
}

/** One running tool call. What a tool notes here is what people see in the activity log. */
export class AgentCall {
  private accounts = new Map<string, { postIds: Set<string>; refusedPostIds: Set<string> }>();
  private refusals: string[] = [];
  private hasDone = false;

  constructor(readonly agent: Agent) {}

  /** Before acting on an account or reading it. Throws if the key does not cover it. */
  requireAccount(accountId: string): void {
    assertAccount(this.agent, accountId);
    this.entry(accountId);
  }

  /** Posts that were read or changed. */
  done(accountId: string, postIds: string[] = []): void {
    this.hasDone = true;
    for (const id of postIds) this.entry(accountId).postIds.add(id);
  }

  /** A post that was refused while the others went on. No account if it is not a known post. */
  refused(reason: string, accountId?: string, postId?: string): void {
    this.refusals.push(reason);
    if (accountId && postId) this.entry(accountId).refusedPostIds.add(postId);
  }

  outcome(): Outcome {
    const count = this.refusals.length;
    if (count === 0) return { result: 'done', message: null };
    return {
      result: this.hasDone ? 'partial' : 'refused',
      message: `${count} refused: ${[...new Set(this.refusals)].join(' ')}`,
    };
  }

  accountRows() {
    return [...this.accounts].map(([userId, { postIds, refusedPostIds }]) => ({
      userId,
      postIds: [...postIds],
      refusedPostIds: [...refusedPostIds],
    }));
  }

  private entry(accountId: string) {
    const entry = this.accounts.get(accountId) ?? {
      postIds: new Set<string>(),
      refusedPostIds: new Set<string>(),
    };
    this.accounts.set(accountId, entry);
    return entry;
  }
}

/** Only messages written for people. Others can hold internal addresses or storage keys. */
function outcomeOf(error: unknown): Outcome {
  if (error instanceof AppError && error.statusCode < 500) {
    return { result: 'refused', message: error.message };
  }
  return {
    result: 'failed',
    message: error instanceof AppError ? error.message : 'Something went wrong in Isekai.',
  };
}

/**
 * Run one tool call. The log row is written first, so a call that cannot be logged does not
 * run, and one that is cut off still shows.
 *
 * @param permission null for tools that only read, which every key may use
 */
export async function runAgentCall<T>(
  agent: Agent,
  { tool, permission }: { tool: string; permission: AgentPermission | null },
  work: (call: AgentCall) => Promise<T>
): Promise<T> {
  const limited = countCall(agent);
  if (limited) {
    const refusal = new AgentRefusal(
      'call_limit',
      `This key may make ${agent.callsPerMinute} calls a minute. Try again in ${limited.waitSeconds} seconds.`,
      limited.waitSeconds
    );
    // Once until it may call again, or an agent in a loop would fill the log
    if (limited.isFirst) {
      await prisma.agentActivity.create({
        data: { keyId: agent.keyId, tool, ...outcomeOf(refusal), finishedAt: new Date() },
      });
    }
    throw refusal;
  }

  const { id } = await prisma.agentActivity.create({ data: { keyId: agent.keyId, tool } });
  const call = new AgentCall(agent);
  const finish = ({ result, message }: Outcome) =>
    afterCommit('save the result of an agent call', () =>
      prisma.agentActivity.update({
        where: { id },
        data: {
          result,
          message: message?.slice(0, MAX_MESSAGE_LENGTH),
          finishedAt: new Date(),
          accounts: { create: call.accountRows() },
        },
      })
    );

  let value: T;
  try {
    assertPermission(agent, permission);
    value = await work(call);
  } catch (error) {
    await finish(outcomeOf(error));
    throw error;
  }
  await finish(call.outcome());
  return value;
}
