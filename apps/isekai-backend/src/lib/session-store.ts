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

import RedisStore from 'connect-redis';
import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';
import { Pool } from 'pg';
import { createOutageLog } from '@isekai/shared/service';
import { RedisClientManager } from './redis-client.js';

const PgSession = connectPgSimple(session);

/** Used when a session has no expiry date of its own. */
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

/** The pool of each Postgres store, which the store itself keeps private. */
const postgresPools = new WeakMap<session.Store, Pool>();

/** How to close each store. The stores keep their connections private. */
const closers = new WeakMap<session.Store, () => Promise<void>>();

/**
 * The session store the settings name: Redis, or Postgres with SESSION_STORE=postgres.
 *
 * It never depends on what can be reached at startup. Another store would not know the
 * sessions, so everyone would be logged out, and again when the first store is back.
 */
export async function createSessionStore(): Promise<session.Store> {
  const choice = process.env.SESSION_STORE?.toLowerCase();
  return choice === 'postgres' || choice === 'postgresql'
    ? createPostgresStore()
    : createRedisStore();
}

function createRedisStore(): session.Store {
  const store = new RedisStore({
    client: RedisClientManager.getConnection(),
    prefix: 'sess:',
    ttl: SESSION_TTL_SECONDS,
  });
  closers.set(store, () => RedisClientManager.close());
  return store;
}

function createPostgresStore(): session.Store {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required for session storage');
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const outage = createOutageLog('[SessionStore] PostgreSQL');
  pool.on('error', (error) => outage.down(error.message));
  pool.on('acquire', outage.up);

  const store = new PgSession({
    pool,
    tableName: 'session',
    createTableIfMissing: true,
    ttl: SESSION_TTL_SECONDS,
  });

  postgresPools.set(store, pool);
  closers.set(store, async () => {
    await store.close(); // Stops its cleanup timer
    await pool.end();
  });
  return store;
}

/** The ids of all sessions in which an account is signed in, in whichever store is in use. */
export async function sessionIdsOf(store: session.Store, userId: string): Promise<string[]> {
  const pool = postgresPools.get(store);
  if (pool) {
    const { rows } = await pool.query<{ sid: string }>(
      `SELECT "sid" FROM "session"
       WHERE ("sess"->'accounts')::jsonb @> $1::jsonb OR "sess"->>'userId' = $2`,
      [JSON.stringify([{ userId }]), userId]
    );
    return rows.map(({ sid }) => sid);
  }
  if (!store.all) throw new Error('This session store cannot list its sessions');

  const sessions = await new Promise<(session.SessionData & { id: string })[]>(
    (resolve, reject) => {
      store.all!((error, found) => (error ? reject(error) : resolve((found ?? []) as never)));
    }
  );
  return sessions
    .filter(
      (entry) =>
        entry.userId === userId || entry.accounts?.some((account) => account.userId === userId)
    )
    .map(({ id }) => id);
}

/** Close the connections of a store made by `createSessionStore`. */
export async function closeSessionStore(store: session.Store): Promise<void> {
  await closers.get(store)?.();
}
