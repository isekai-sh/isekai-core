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

/** Creating, changing and ending agent keys, for the people who own or are covered by them. */

import { prisma } from '../db/index.js';
import type { AgentPermission, Prisma, User } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { generateAgentKey, isInstanceAdmin, serverDay } from './agent-access.js';

type Tx = Prisma.TransactionClient;

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIFE_DAYS = 90;
const MAX_LIFE_DAYS = 366;

export interface AgentKeySettings {
  name: string;
  accountIds: string[];
  permissions: AgentPermission[];
  callsPerMinute?: number;
  postsPerDay?: number;
  publishNeedsApproval?: boolean;
  expiresAt?: Date;
}

const person = { select: { id: true, username: true, avatarUrl: true } } as const;
const withPeople = {
  creator: person,
  accounts: { include: { user: person }, orderBy: { user: { username: 'asc' } } },
} as const satisfies Prisma.AgentKeyInclude;
type KeyWithPeople = Prisma.AgentKeyGetPayload<{ include: typeof withPeople }>;

/** What everyone who is concerned by a key may see. */
function serializeCommon(key: KeyWithPeople) {
  const isExpired = key.expiresAt <= new Date();
  return {
    id: key.id,
    name: key.name,
    creator: key.creator,
    permissions: key.permissions,
    callsPerMinute: key.callsPerMinute,
    postsPerDay: key.postsPerDay,
    publishNeedsApproval: key.publishNeedsApproval,
    state: key.revokedAt ? 'revoked' : isExpired ? 'expired' : 'active',
    createdAt: key.createdAt.toISOString(),
    expiresAt: key.expiresAt.toISOString(),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
    revokedAt: key.revokedAt?.toISOString() ?? null,
  };
}

function serializeKey(key: KeyWithPeople) {
  return {
    ...serializeCommon(key),
    keyPrefix: key.keyPrefix,
    postsUsedToday: key.postsUsedOn?.getTime() === serverDay().getTime() ? key.postsUsed : 0,
    accounts: key.accounts.map(({ user, optedOutAt }) => ({
      ...user,
      optedOutAt: optedOutAt?.toISOString() ?? null,
    })),
  };
}

function checkExpiry(expiresAt: Date): Date {
  if (expiresAt.getTime() <= Date.now()) {
    throw new AppError(400, 'The expiry date must be in the future');
  }
  if (expiresAt.getTime() > Date.now() + MAX_LIFE_DAYS * DAY_MS) {
    throw new AppError(400, 'A key can be valid for a year at most');
  }
  return expiresAt;
}

/** The accounts must exist, and only a key made by an admin may cover someone else's. */
async function checkAccounts(
  tx: Tx,
  accountIds: string[],
  creator: Pick<User, 'id' | 'deviantartId'>
) {
  const ids = [...new Set(accountIds)];
  if (ids.some((id) => id !== creator.id) && !(await isInstanceAdmin(creator.deviantartId, tx))) {
    throw new AppError(403, 'Only a key made by an admin can cover other accounts');
  }
  const found = await tx.user.count({ where: { id: { in: ids } } });
  if (found !== ids.length) throw new AppError(400, 'One of the accounts does not exist');
  return ids;
}

async function checkApproval(tx: Tx, needsApproval: boolean | undefined, editor: User) {
  if (needsApproval === false && !(await isInstanceAdmin(editor.deviantartId, tx))) {
    throw new AppError(403, 'Only an admin can let a key publish without approval');
  }
}

/** Requests nobody has answered yet end with the access they were made with. */
async function cancelWaitingRequests(tx: Tx, where: Prisma.AgentRequestWhereInput) {
  await tx.agentRequest.updateMany({
    where: { ...where, state: 'waiting' },
    data: { state: 'cancelled', decidedAt: new Date() },
  });
}

/** Changes to one key wait for each other, and for work that relies on it. */
async function lockKey(tx: Tx, keyId: string) {
  await tx.$queryRaw`SELECT "id" FROM "agent_keys" WHERE "id" = ${keyId} FOR UPDATE`;
}

const notFound = () => new AppError(404, 'Agent key not found');

/** A key the user manages: their own, or any for an admin. */
async function findManaged(tx: Tx, keyId: string, user: User) {
  await lockKey(tx, keyId);
  const key = await tx.agentKey.findUnique({
    where: { id: keyId },
    include: { creator: true, accounts: { include: { user: person } } },
  });
  if (!key || (key.userId !== user.id && !(await isInstanceAdmin(user.deviantartId, tx)))) {
    throw notFound();
  }
  return key;
}

/** The accounts a new key of this user can cover. */
export async function listCoverableAccounts(user: User) {
  const isAdmin = await isInstanceAdmin(user.deviantartId);
  return prisma.user.findMany({
    where: isAdmin ? {} : { id: user.id },
    orderBy: { username: 'asc' },
    ...person,
  });
}

/** Their own keys, or every key on the instance for an admin. */
export async function listAgentKeys(user: User) {
  const isAdmin = await isInstanceAdmin(user.deviantartId);
  const keys = await prisma.agentKey.findMany({
    where: isAdmin ? {} : { userId: user.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: withPeople,
  });
  return keys.map(serializeKey);
}

/** Keys of other people that cover the user's account. Says nothing about other accounts. */
export async function listCoveringKeys(user: User) {
  const keys = await prisma.agentKey.findMany({
    where: {
      userId: { not: user.id },
      revokedAt: null,
      accounts: { some: { userId: user.id, optedOutAt: null } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: withPeople,
  });
  return keys.map(serializeCommon);
}

export async function createAgentKey(user: User, settings: AgentKeySettings) {
  const { accountIds, expiresAt, ...fields } = settings;
  const { key, hash, prefix } = generateAgentKey();

  const created = await prisma.$transaction(async (tx) => {
    await checkApproval(tx, settings.publishNeedsApproval, user);
    const ids = await checkAccounts(tx, accountIds, user);
    return tx.agentKey.create({
      data: {
        ...fields,
        permissions: [...new Set(fields.permissions)],
        userId: user.id,
        keyHash: hash,
        keyPrefix: prefix,
        expiresAt: checkExpiry(expiresAt ?? new Date(Date.now() + DEFAULT_LIFE_DAYS * DAY_MS)),
        accounts: { create: ids.map((userId) => ({ userId })) },
      },
      include: withPeople,
    });
  });
  return { ...serializeKey(created), key };
}

/** Works on expired keys too, which a new date makes valid again. */
export async function updateAgentKey(
  user: User,
  keyId: string,
  { accountIds, permissions, expiresAt, ...fields }: Partial<AgentKeySettings>
) {
  const updated = await prisma.$transaction(async (tx) => {
    const key = await findManaged(tx, keyId, user);
    if (key.revokedAt) throw new AppError(409, 'This key is revoked and cannot be changed');
    await checkApproval(tx, fields.publishNeedsApproval, user);

    if (accountIds) {
      // Judged by who made the key, as that is who holds it
      const ids = await checkAccounts(tx, accountIds, key.creator);
      const optedOut = key.accounts.find((row) => row.optedOutAt && ids.includes(row.userId));
      if (optedOut) {
        throw new AppError(
          409,
          `${optedOut.user.username} removed their account from this key, so it cannot be added again`
        );
      }
      await tx.agentKeyAccount.deleteMany({
        where: { keyId, optedOutAt: null, userId: { notIn: ids } },
      });
      await tx.agentKeyAccount.createMany({
        data: ids.map((userId) => ({ keyId, userId })),
        skipDuplicates: true,
      });
      await cancelWaitingRequests(tx, { keyId, userId: { notIn: ids } });
    }
    if (permissions && !permissions.includes('publish')) {
      await cancelWaitingRequests(tx, { keyId, kind: 'publish_now' });
    }

    return tx.agentKey.update({
      where: { id: keyId },
      data: {
        ...fields,
        permissions: permissions && [...new Set(permissions)],
        expiresAt: expiresAt && checkExpiry(expiresAt),
      },
      include: withPeople,
    });
  });
  return serializeKey(updated);
}

/** Ends a key at once, with its waiting requests. The key and its activity stay listed. */
export async function revokeAgentKey(user: User, keyId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const key = await findManaged(tx, keyId, user);
    if (key.revokedAt) return;
    await tx.agentKey.update({ where: { id: keyId }, data: { revokedAt: new Date() } });
    await cancelWaitingRequests(tx, { keyId });
  });
}

/** An artist takes their account out of someone else's key, for good. */
export async function leaveAgentKey(user: User, keyId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockKey(tx, keyId);
    const key = await tx.agentKey.findFirst({
      where: { id: keyId, accounts: { some: { userId: user.id } } },
    });
    if (!key) throw notFound();
    if (key.userId === user.id) {
      throw new AppError(400, 'This is your own key. Change its accounts or revoke it instead.');
    }
    await tx.agentKeyAccount.updateMany({
      where: { keyId, userId: user.id, optedOutAt: null },
      data: { optedOutAt: new Date() },
    });
    await cancelWaitingRequests(tx, { keyId, userId: user.id });
  });
}

/**
 * The calls made with a key, newest first. Whoever manages the key sees all of them. A covered
 * artist sees only those that touched their account, and only their part of them.
 */
export async function listAgentActivity(
  user: User,
  keyId: string,
  { cursor, limit }: { cursor?: string; limit: number }
) {
  const key = await prisma.agentKey.findUnique({ where: { id: keyId } });
  if (!key) throw notFound();
  const isManager = key.userId === user.id || (await isInstanceAdmin(user.deviantartId));
  const mine = { accounts: { some: { userId: user.id } } };
  if (!isManager) {
    const isConcerned =
      (await prisma.agentKey.count({ where: { id: keyId, ...mine } })) > 0 ||
      (await prisma.agentActivity.count({ where: { keyId, ...mine } })) > 0;
    if (!isConcerned) throw notFound();
  }

  const rows = await prisma.agentActivity.findMany({
    where: { keyId, ...(isManager ? {} : mine) },
    include: { accounts: { include: { user: person } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, limit);

  return {
    activity: page.map((row) => {
      const visible = row.accounts.filter((entry) => isManager || entry.userId === user.id);
      const isPartOnly = visible.length < row.accounts.length;
      return {
        id: row.id,
        tool: row.tool,
        // With other accounts involved, both can be about a post of someone else
        result: isPartOnly ? null : row.result,
        message: isPartOnly ? null : row.message,
        createdAt: row.createdAt.toISOString(),
        finishedAt: row.finishedAt?.toISOString() ?? null,
        accounts: visible.map((entry) => ({
          ...entry.user,
          postIds: entry.postIds,
          refusedPostIds: entry.refusedPostIds,
        })),
      };
    }),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}
