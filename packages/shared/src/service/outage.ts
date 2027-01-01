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
 * Says once that a connection is lost and once that it is back, however often it is tried in
 * between.
 */
export function createOutageLog(name: string) {
  let isDown = false;
  return {
    down(reason: string): void {
      if (isDown) return;
      isDown = true;
      console.error(`${name}: no connection, trying again: ${reason}`);
    },
    up(): void {
      if (isDown) console.log(`${name}: connected again`);
      isDown = false;
    },
  };
}

/** The outages of PostgreSQL. The pool in `db` says when it is back. */
export const databaseOutage = createOutageLog('[PostgreSQL] Database');

const CONNECTION_LOST =
  /Can't reach database server|Server has closed the connection|Client has encountered a connection error|Connection terminated|Code: `57P0[1-3]`|\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE)\b/;

/**
 * Whether a message from Prisma says that PostgreSQL could not be reached. If so, the outage is
 * in the log. The cause is on the last line, below the query.
 */
export function reportDatabaseMessage(message: string): boolean {
  const reason = message.trim().split('\n').at(-1)!;
  if (!CONNECTION_LOST.test(reason)) return false;
  databaseOutage.down(reason);
  return true;
}

/** Whether a network error is about the server in DATABASE_URL and not, for example, storage. */
function isFromDatabaseServer(error: NodeJS.ErrnoException): boolean {
  try {
    const { hostname, port } = new URL(process.env.DATABASE_URL!);
    // One error for each address of a name such as localhost
    const cause = (error as Partial<AggregateError>).errors?.[0] ?? error;
    return cause.hostname === hostname || cause.port === Number(port || 5432);
  } catch {
    return false;
  }
}

/**
 * The same for an error. A lost connection inside a transaction or in the session store comes as
 * a plain error, and Prisma does not report it anywhere else.
 */
export function reportDatabaseOutage(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const isFromDatabase =
    error.name.startsWith('PrismaClient') ||
    /^(Client has encountered a connection error|Connection terminated)/.test(error.message) ||
    isFromDatabaseServer(error);
  return (
    isFromDatabase &&
    reportDatabaseMessage(error.message || (error as NodeJS.ErrnoException).code || '')
  );
}
