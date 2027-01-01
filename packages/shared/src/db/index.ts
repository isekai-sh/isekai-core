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

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { databaseOutage, reportDatabaseMessage } from '../service/outage.js';

// Create PostgreSQL pool
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

// Log an outage once when it starts and once when it ends. Only a working connection is acquired.
pool.on('error', (error) => databaseOutage.down(error.message));
pool.on('acquire', databaseOutage.up);

// Create Prisma adapter
const adapter = new PrismaPg(pool);

// Singleton pattern
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createClient(): PrismaClient {
  const client = new PrismaClient({
    adapter,
    log: [
      { emit: 'event', level: 'error' },
      ...(process.env.NODE_ENV === 'development' ? (['warn'] as const) : []),
    ],
  });
  client.$on('error', ({ message }) => {
    if (!reportDatabaseMessage(message)) console.error('prisma:error', message);
  });
  return client;
}

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

/** Close the database connections, after the queries that still run. */
export async function closeDatabase(): Promise<void> {
  await prisma.$disconnect();
  await pool.end();
}

// Re-export all Prisma types
export * from '@prisma/client';

// Legacy alias
export const db = prisma;
