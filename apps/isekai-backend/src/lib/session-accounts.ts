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
 * Which accounts a browser is signed in to. This is the only code that reads or changes that
 * list, and the only place that decides for which account a request works.
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { Request } from 'express';
import type { SessionData, Store } from 'express-session';
import { ACCOUNT_HEADER, type AuthStartInput } from '@isekai/shared/api';
import { prisma } from '../db/index.js';
import type { User } from '../db/index.js';
import { AppError } from '../middleware/error.js';
import { sessionIdsOf } from './session-store.js';

/** An account that is signed in, and since when. */
export interface SignedInAccount {
  userId: string;
  addedAt: string;
}

/** A visit to DeviantArt that has to come back. The answer uses it up. */
export interface StartedLogin {
  intent: AuthStartInput['intent'];
  /** Of the account to reconnect */
  userId?: string;
  returnTo: string;
  state: string;
  verifier: string;
  startedAt: number;
}

declare module 'express-session' {
  interface SessionData {
    accounts?: SignedInAccount[];
    login?: StartedLogin;
    /** This id was replaced at a login. It gives no access, it can only still sign out. */
    movedTo?: string;
    /** The one account of a session made before several were possible */
    userId?: string;
  }
}

type Stored = Partial<SessionData>;

/** How long a replaced session id is remembered, for requests that were already on the way. */
const MOVED_MS = 60_000;

// lib/env.ts validates the value at startup
const maxAgeMs = () => (Number(process.env.SESSION_MAX_AGE_DAYS) || 7) * 24 * 60 * 60_000;

/** Accounts of a session whose own login is not too long ago. */
export function accountsOf(session: Stored | undefined, now = Date.now()): SignedInAccount[] {
  if (!session || session.movedTo) return [];
  const maxAge = maxAgeMs();
  return (session.accounts ?? []).filter(
    // An unreadable date is not greater than anything, so it counts as ended
    ({ addedAt }) => Date.parse(addedAt) + maxAge > now
  );
}

/** From { userId } to a list of one. Nobody knows when that login was, so it counts from now. */
function convertOld(session: Stored): void {
  if (!session.userId) return;
  const { userId } = session;
  for (const old of [
    'userId',
    'instanceUserRole',
    'oauthState',
    'oauthCodeVerifier',
    'oauthReauthUserId',
  ]) {
    delete (session as Record<string, unknown>)[old];
  }
  session.accounts ??= [{ userId, addedAt: new Date().toISOString() }];
}

const queues = new Map<string, Promise<unknown>>();

/**
 * One change of a session at a time. Only one API process serves an installation, so this needs
 * no lock outside of it.
 */
function oneAtATime<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(sessionId) ?? Promise.resolve()).then(work);
  const done = result.then(
    () => {},
    () => {}
  );
  queues.set(sessionId, done);
  void done.then(() => {
    if (queues.get(sessionId) === done) queues.delete(sessionId);
  });
  return result;
}

const settle =
  (resolve: () => void, reject: (error: unknown) => void) =>
  (error?: unknown): void =>
    error ? reject(error) : resolve();

const load = (store: Store, id: string) =>
  new Promise<Stored | null>((resolve, reject) => {
    store.get(id, (error, found) => (error ? reject(error) : resolve(found ?? null)));
  });
const save = (store: Store, id: string, session: Stored) =>
  new Promise<void>((resolve, reject) => {
    store.set(id, session as SessionData, settle(resolve, reject));
  });
const destroy = (store: Store, id: string) =>
  new Promise<void>((resolve, reject) => store.destroy(id, settle(resolve, reject)));

/** express-session writes a session again after the answer, unless it saved this state itself. */
const saveOf = (req: Request) =>
  new Promise<void>((resolve, reject) => req.session.save(settle(resolve, reject)));
const reloadOf = (req: Request) =>
  new Promise<void>((resolve, reject) => req.session.reload(settle(resolve, reject)));

/**
 * Changes the session of a request as it is stored now, not as it was when the request began, so
 * that no request brings back an account that another tab signed out. Meanwhile it can have ended
 * or got a new id. Then nothing is changed.
 */
function changeSession(
  req: Request,
  change: (session: Stored) => void
): Promise<'changed' | 'ended' | 'moved'> {
  return oneAtATime(req.sessionID, async () => {
    const stored = await load(req.sessionStore, req.sessionID);
    if (!stored) return 'ended';
    if (stored.movedTo) return 'moved';
    await reloadOf(req);
    convertOld(req.session);
    change(req.session);
    await saveOf(req);
    return 'changed';
  });
}

/** The accounts of a request's session. Converts a session of an earlier version, once. */
export async function signedInAccounts(req: Request): Promise<SignedInAccount[]> {
  if (req.session?.userId) await changeSession(req, () => {});
  return accountsOf(req.session);
}

/**
 * The account that a request without a key works for: the one it names, if it is signed in here.
 * There is no default, so that nothing can act on the wrong one by accident.
 */
export async function namedAccount(req: Request): Promise<User> {
  const accounts = await signedInAccounts(req);
  if (accounts.length === 0) {
    throw new AppError(401, 'Your session has ended. Sign in again.');
  }
  const id = accountHeader(req.headers);
  if (!id) {
    throw new AppError(400, 'The request does not say which account it is for. Reload the page.', {
      code: 'account_required',
    });
  }
  const isSignedIn = accounts.some(({ userId }) => userId === id);
  const user = isSignedIn && (await prisma.user.findUnique({ where: { id } }));
  if (!user) {
    // The same answer if it does not exist, so that nobody can find out which ids do
    throw new AppError(403, 'This account is not signed in here.', {
      code: 'account_not_signed_in',
    });
  }
  return user;
}

function accountHeader(headers: IncomingHttpHeaders): string | undefined {
  const value = headers[ACCOUNT_HEADER.toLowerCase()];
  return typeof value === 'string' ? value : undefined;
}

/**
 * For something that is asked for by its id. Another account of the same browser may know that it
 * owns it, and the app offers to open it there. For everyone else it does not exist.
 */
export function assertOwner(req: Request, ownerId: string | undefined, notFound: string): void {
  if (ownerId && ownerId === req.user!.id) return;
  // A key works for its own account only, whatever the browser is signed in to
  const isSignedIn =
    !req.apiKeyAuth && accountsOf(req.session).some(({ userId }) => userId === ownerId);
  if (!ownerId || !isSignedIn) throw new AppError(404, notFound);
  throw new AppError(409, 'This belongs to another account that is signed in here.', {
    code: 'other_account',
    accountId: ownerId,
  });
}

/** Keeps what the answer of DeviantArt has to match. Only the last started login counts. */
export async function startLogin(req: Request, login: StartedLogin): Promise<void> {
  const result = await changeSession(req, (session) => {
    session.login = login;
  });
  if (result === 'moved') {
    // A login in another tab ended just now. Starting here as well would replace its session.
    throw new AppError(409, 'Another sign-in has just finished. Reload the page and try again.');
  }
  if (result === 'ended') {
    // Nobody is signed in in this browser yet, or not any more
    delete req.session.accounts;
    delete req.session.userId;
    req.session.login = login;
    await saveOf(req);
  }
}

/** The login that an answer with this state belongs to. Each can be taken once. */
export async function takeLogin(
  req: Request,
  isExpected: (login: StartedLogin) => boolean
): Promise<StartedLogin | null> {
  const taken: StartedLogin[] = [];
  await changeSession(req, (session) => {
    if (!session.login || !isExpected(session.login)) return;
    taken.push(session.login);
    delete session.login;
  });
  return taken[0] ?? null;
}

/**
 * Signs in an account after its login, under a new session id, and sends the browser on.
 * `refuse` sees who is signed in at that moment. Its reason, or the one for a session that ended
 * during the login, goes to `answer`. An ended one means that somebody signed out of everything,
 * and then nothing may come back.
 */
export function addAccount<Reason extends string>(
  req: Request,
  userId: string,
  refuse: (isSignedIn: boolean, count: number) => Reason | null,
  answer: (refused: Reason | 'session_ended' | null) => void
): Promise<void> {
  const { sessionID: oldId, sessionStore: store } = req;
  return oneAtATime(oldId, async () => {
    const stored = await load(store, oldId);
    if (!stored || stored.movedTo) return answer('session_ended');
    const accounts = accountsOf(stored);
    const others = accounts.filter((account) => account.userId !== userId);
    const refused = refuse(others.length < accounts.length, accounts.length);
    if (refused) return answer(refused);

    // The new one first: if that fails, everyone is still signed in
    (store as Store & { generate(req: Request): void }).generate(req);
    req.session.accounts = [...others, { userId, addedAt: new Date().toISOString() }];
    await saveOf(req);
    await save(store, oldId, {
      cookie: {
        originalMaxAge: MOVED_MS,
        expires: new Date(Date.now() + MOVED_MS),
      } as SessionData['cookie'],
      movedTo: req.sessionID,
    });

    // express-session saves a new session once more with the answer. A sign-out waits for that.
    const answered = new Promise<void>((resolve) => req.res!.once('close', resolve));
    answer(null);
    await answered;
  });
}

/** Takes accounts out of a stored session and ends it if none is left. Follows a new id. */
async function removeFromStored(
  store: Store,
  id: string,
  isLeaving: (userId: string) => boolean
): Promise<void> {
  const movedTo = await oneAtATime(id, async () => {
    const stored = await load(store, id);
    if (!stored || stored.movedTo) return stored?.movedTo;
    convertOld(stored);
    stored.accounts = accountsOf(stored).filter(({ userId }) => !isLeaving(userId));
    await (stored.accounts.length > 0 ? save(store, id, stored) : destroy(store, id));
  });
  if (movedTo) await removeFromStored(store, movedTo, isLeaving);
}

/**
 * Signs out one account or all. Also works if a login in another tab gave the session a new id
 * meanwhile. Returns who is still signed in.
 */
export async function signOut(
  req: Request,
  target: { accountId: string } | { all: true }
): Promise<SignedInAccount[]> {
  const isLeaving = (userId: string) => 'all' in target || userId === target.accountId;
  await removeFromStored(req.sessionStore, req.sessionID, isLeaving);
  // This request still holds the old list. Take over what is stored, or let go of the session.
  if ((await changeSession(req, () => {})) === 'changed') return accountsOf(req.session);
  await new Promise<void>((resolve, reject) => req.session.destroy(settle(resolve, reject)));
  return [];
}

/** Takes a removed account out of every session, in whichever store is in use. */
export async function removeFromAllSessions(store: Store, userId: string): Promise<void> {
  for (const id of await sessionIdsOf(store, userId)) {
    await removeFromStored(store, id, (signedIn) => signedIn === userId);
  }
}
