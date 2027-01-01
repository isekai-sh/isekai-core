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

import { Router, type Request } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  MAX_SESSION_ACCOUNTS,
  type Session,
  type SessionAccount,
  type SignOutInput,
} from '@isekai/shared/api';
import { prisma } from '../db/index.js';
import type { User } from '../db/index.js';
import { isInstanceAdmin } from '../lib/agent-access.js';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { spaceOutOverdue } from '../lib/pause.js';
import { tabWhere } from '../lib/post-row.js';
import {
  addAccount,
  signedInAccounts,
  signOut,
  startLogin,
  takeLogin,
  type SignedInAccount,
  type StartedLogin,
} from '../lib/session-accounts.js';
import { AppError } from '../middleware/error.js';

const router = Router();

const DEVIANTART_AUTH_URL = 'https://www.deviantart.com/oauth2/authorize';
const DEVIANTART_TOKEN_URL = 'https://www.deviantart.com/oauth2/token';
const DEVIANTART_API_URL = 'https://www.deviantart.com/api/v1/oauth2';

/** How long a visit to DeviantArt may take. */
const LOGIN_LIMIT_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});
type Tokens = z.infer<typeof tokenResponseSchema>;

const profileSchema = z.object({
  userid: z.string().min(1),
  username: z.string().min(1),
  usericon: z.string().nullish(),
});
type Profile = z.infer<typeof profileSchema>;

/** Why a login ended without signing anybody in. The app explains each of them. */
type Refusal =
  | 'access_denied'
  | 'account_limit_reached'
  | 'already_added'
  | 'invalid_state'
  | 'missing_code'
  | 'oauth_failed'
  | 'session_ended'
  | 'team_invites_disabled'
  | 'too_many_accounts'
  | 'wrong_account';

/** A page of this app, or null for anything that would lead elsewhere. */
function pagePath(value: string): string | null {
  const { origin } = new URL(env.FRONTEND_URL);
  // Parsed like a browser does, which ignores tabs and turns backslashes around
  const url = URL.canParse(value, origin) ? new URL(value, origin) : null;
  if (!value.startsWith('/') || url?.origin !== origin) return null;
  return /^\/($|@[^/])/.test(url.pathname) ? url.pathname + url.search + url.hash : null;
}

const startSchema = z
  .object({
    intent: z.enum(['sign_in', 'add', 'reconnect']),
    accountId: z.string().optional(),
    returnTo: z
      .string()
      .max(2_000)
      .transform((value, context) => {
        const path = pagePath(value);
        if (path) return path;
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'This is not a page of Isekai' });
        return z.NEVER;
      }),
  })
  .refine(({ intent, accountId }) => (intent === 'reconnect') === (accountId !== undefined), {
    message: 'Only a reconnect names an account',
    path: ['accountId'],
  });

const signOutSchema = z.union([
  z.object({ accountId: z.string().min(1) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

const needsReconnect = (user: User) =>
  user.deviantArtAuthState === 'reauth_required' || user.refreshTokenExpiresAt <= new Date();

/** A number beside the name of an account. Without it people can still switch. */
async function countPosts(userId: string, tab: 'review' | 'failed'): Promise<number> {
  try {
    return await prisma.deviation.count({ where: tabWhere(userId, tab) });
  } catch (error) {
    logger.warn('Could not count posts for the account menu', { userId, tab, error: `${error}` });
    return 0;
  }
}

/** The accounts as people see them, in the order they were added. */
async function describe(accounts: SignedInAccount[]): Promise<SessionAccount[]> {
  const ids = accounts.map(({ userId }) => userId);
  const users = await prisma.user.findMany({ where: { id: { in: ids } } });
  return Promise.all(
    ids
      .flatMap((id) => users.find((user) => user.id === id) ?? [])
      .map(async (user) => {
        const [isAdmin, toReview, failed] = await Promise.all([
          isInstanceAdmin(user.deviantartId),
          countPosts(user.id, 'review'),
          countPosts(user.id, 'failed'),
        ]);
        return {
          id: user.id,
          username: user.username,
          picture: user.avatarUrl,
          isAdmin,
          needsReconnect: needsReconnect(user),
          toReview,
          failed,
        };
      })
  );
}

// These name no account in the header: they are about all accounts of this browser

router.get('/session', async (req, res) => {
  const accounts = await describe(await signedInAccounts(req));
  if (accounts.length === 0) throw new AppError(401, 'Nobody is signed in here.');
  res.json({ accounts } satisfies Session);
});

router.post('/start', async (req, res) => {
  const { intent, accountId, returnTo } = startSchema.parse(req.body);
  const accounts = await signedInAccounts(req);
  if (intent === 'reconnect' && !accounts.some(({ userId }) => userId === accountId)) {
    throw new AppError(403, 'This account is not signed in here.', {
      code: 'account_not_signed_in',
    });
  }
  if (intent === 'add' && accounts.length >= MAX_SESSION_ACCOUNTS) {
    throw new AppError(
      409,
      `${MAX_SESSION_ACCOUNTS} accounts are signed in here, and more are not possible. Sign out of one first.`
    );
  }

  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const startedAt = Date.now();
  await startLogin(req, { intent, userId: accountId, returnTo, state, verifier, startedAt });

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.DEVIANTART_CLIENT_ID!,
    redirect_uri: process.env.DEVIANTART_REDIRECT_URI!,
    scope: 'user browse stash publish note message gallery',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  res.json({ url: `${DEVIANTART_AUTH_URL}?${params}` });
});

router.post('/sign-out', async (req, res) => {
  const target = signOutSchema.parse(req.body) as SignOutInput;
  const accounts = await describe(await signOut(req, target));
  res.json({ accounts } satisfies Session);
});

const isSame = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Trades the code for the tokens of the account, and asks whose they are. */
async function askDeviantArt(
  code: string,
  verifier: string
): Promise<{ tokens: Tokens; profile: Profile }> {
  const tokenResponse = await fetch(DEVIANTART_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: process.env.DEVIANTART_CLIENT_ID!,
      client_secret: process.env.DEVIANTART_CLIENT_SECRET!,
      redirect_uri: process.env.DEVIANTART_REDIRECT_URI!,
      code,
      code_verifier: verifier,
    }),
  });
  if (!tokenResponse.ok) {
    throw new Error(`DeviantArt refused the code (${tokenResponse.status})`);
  }
  const tokens = tokenResponseSchema.parse(await tokenResponse.json());

  const userResponse = await fetch(`${DEVIANTART_API_URL}/user/whoami`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!userResponse.ok) {
    const answer = (await userResponse.text()).slice(0, 500);
    throw new Error(
      `DeviantArt did not say whose login it was (${userResponse.status}): ${answer}`
    );
  }
  return { tokens, profile: profileSchema.parse(await userResponse.json()) };
}

/** Why somebody may not join this server, or null. Everyone who already has an account may. */
async function refuseNewcomer(profile: Profile, isNew: boolean): Promise<Refusal | null> {
  // 0 = unlimited
  if (isNew && env.MAX_DA_ACCOUNTS > 0 && (await prisma.user.count()) >= env.MAX_DA_ACCOUNTS) {
    return 'account_limit_reached';
  }
  const member = await prisma.instanceUser.findUnique({ where: { daUserId: profile.userid } });
  if (member) return null;
  const [members, settings] = await Promise.all([
    prisma.instanceUser.count(),
    prisma.instanceSettings.findUnique({ where: { id: 'singleton' } }),
  ]);
  // The setting of the admins overrides the one of the environment
  const isOpen = settings?.teamInvitesEnabled ?? env.TEAM_INVITES_ENABLED;
  return members === 0 || isOpen ? null : 'team_invites_disabled';
}

/** Saves the tokens and the profile of a login. The first person on a server is its admin. */
async function saveLogin(tokens: Tokens, profile: Profile): Promise<User> {
  const now = new Date();
  const fields = {
    username: profile.username,
    avatarUrl: profile.usericon ?? null,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    tokenExpiresAt: new Date(now.getTime() + tokens.expires_in * 1000),
    refreshTokenExpiresAt: new Date(now.getTime() + env.REFRESH_TOKEN_EXPIRY_DAYS * DAY_MS),
    lastTokenValidatedAt: now,
  };
  const user = await prisma.user.upsert({
    where: { deviantartId: profile.userid },
    create: { deviantartId: profile.userid, ...fields },
    update: {
      ...fields,
      lastRefreshTokenRefresh: null,
      deviantArtAuthState: 'active',
      // Stops a refresh of the old tokens that is still running from replacing these
      credentialVersion: { increment: 1 },
      lastRefreshAttemptAt: null,
      authFailureCode: null,
      authFailureAt: null,
      refreshLeaseOwner: null,
      refreshLeaseExpiresAt: null,
    },
  });

  const member = await prisma.instanceUser.findUnique({ where: { daUserId: profile.userid } });
  if (member) {
    await prisma.instanceUser.update({ where: { id: member.id }, data: { lastLoginAt: now } });
  } else {
    const { role } = await prisma.instanceUser.create({
      data: {
        daUserId: profile.userid,
        daUsername: profile.username,
        daAvatar: profile.usericon ?? null,
        role: (await prisma.instanceUser.count()) === 0 ? 'admin' : 'member',
        lastLoginAt: now,
      },
    });
    logger.info('New member', { userId: user.id, username: user.username, role });
  }
  return user;
}

/** Posts that waited for the login go out with their old gaps, not all at once. */
async function resumeWaitingPosts(userId: string): Promise<void> {
  try {
    await spaceOutOverdue(userId);
  } catch (error) {
    // The login counts all the same. The publisher looks for overdue posts by itself.
    logger.error('Could not give waiting posts new times after a reconnect', {
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const accountPath = (username: string) => `/@${encodeURIComponent(username)}`;

/** The page the login started from if it is one of this account, or its Home. */
function pageAfterLogin(returnTo: string, username: string): string {
  const own = accountPath(username).toLowerCase();
  const isOwn = returnTo.toLowerCase().split(/[/?#]/)[1] === own.slice(1);
  return isOwn ? returnTo : `${accountPath(username)}/`;
}

// DeviantArt sends the browser back here
router.get('/deviantart/callback', async (req: Request, res) => {
  const { code, error, state } = req.query;
  const site = env.FRONTEND_URL.replace(/\/$/, '');

  let login: StartedLogin | null = null;
  const refuse = (reason: Refusal, name?: string) => {
    logger.warn('Login refused', { reason, intent: login?.intent });
    const params = new URLSearchParams({ error: reason });
    if (login) {
      params.set('intent', login.intent);
      params.set('returnTo', login.returnTo);
      if (login.userId) params.set('accountId', login.userId);
    }
    if (name) params.set('name', name);
    res.redirect(`${site}/callback?${params}`);
  };

  try {
    if (typeof state === 'string') {
      login = await takeLogin(
        req,
        (started) =>
          isSame(started.state, state) && Date.now() - started.startedAt <= LOGIN_LIMIT_MS
      );
    } else if (error === 'access_denied') {
      return refuse('access_denied');
    }
    // Nothing of an answer that nobody asked for is used
    if (!login) return refuse('invalid_state');
    if (error) return refuse(error === 'access_denied' ? 'access_denied' : 'oauth_failed');
    if (typeof code !== 'string' || !code) return refuse('missing_code');

    const { tokens, profile } = await askDeviantArt(code, login.verifier);
    const existing = await prisma.user.findUnique({ where: { deviantartId: profile.userid } });
    if (login.intent === 'reconnect' && existing?.id !== login.userId) {
      return refuse('wrong_account', profile.username);
    }
    const refusal = await refuseNewcomer(profile, !existing);
    if (refusal) return refuse(refusal, profile.username);

    const user = await saveLogin(tokens, profile);
    if (existing && needsReconnect(existing)) await resumeWaitingPosts(user.id);

    const page = `${site}${pageAfterLogin(login.returnTo, user.username)}`;
    await addAccount(
      req,
      user.id,
      (isSignedIn, count) => {
        // Signed out in another tab during the login: connected again, but still signed out
        if (login.intent === 'reconnect') return isSignedIn ? null : 'signed_out';
        if (isSignedIn) return login.intent === 'add' ? 'already_added' : null;
        return count >= MAX_SESSION_ACCOUNTS ? 'too_many_accounts' : null;
      },
      (refused) => {
        if (!refused || refused === 'signed_out') res.redirect(page);
        else refuse(refused, user.username);
      }
    );
  } catch (failure) {
    logger.error('Login failed', {
      error: failure instanceof Error ? failure.message : String(failure),
      stack: failure instanceof Error ? failure.stack : undefined,
    });
    if (!res.headersSent) refuse('oauth_failed');
  }
});

export { router as authRouter };
