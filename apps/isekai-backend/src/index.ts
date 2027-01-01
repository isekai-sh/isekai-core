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

import '@isekai/shared'; // Load config from root .env (single source of truth)
import './lib/env.js'; // Validate environment variables before anything else
import { handleShutdown, shutdownLimitMs } from '@isekai/shared/service';

import { createApp } from './app.js';
import { closeDatabase } from './db/index.js';
import { createSessionStore, closeSessionStore } from './lib/session-store.js';
import { RedisClientManager } from './lib/redis-client.js';
import { trackRequests } from './lib/request-drain.js';
import { closeProducerQueues } from './queues/queue.js';
import { startHealthReporter } from './lib/health-reporter.js';
import { env } from './lib/env.js';

const PORT = env.PORT;
/** How long the first requests may wait for Redis. Without it the API starts anyway. */
const REDIS_START_WAIT_MS = 5_000;
/** Long requests such as uploads may take this long to finish on a stop. */
const SHUTDOWN_LIMIT_MS = shutdownLimitMs(60);

/**
 * Initialize and start the Express server
 */
async function startServer() {
  await RedisClientManager.waitUntilReady(REDIS_START_WAIT_MS);
  const sessionStore = await createSessionStore();

  const app = createApp({ sessionStore });

  // Note: Stuck job recovery runs in isekai-publisher service (not here)
  // The publisher service is responsible for recovering its own stuck jobs

  // Start server
  const server = app.listen(PORT, () => {
    console.log(`Backend ready on :${PORT} (${env.NODE_ENV})`);

    // Start health reporter for control plane integration
    startHealthReporter();
  });

  const drainRequests = trackRequests(server);

  handleShutdown({
    name: 'API',
    limitMs: SHUTDOWN_LIMIT_MS,
    drain: async () => {
      await drainRequests();
      await closeProducerQueues();
      await closeSessionStore(sessionStore);
      await RedisClientManager.close();
      await closeDatabase();
    },
  });
}

// Start the server
startServer().catch((error) => {
  console.error('Startup failed:', error);
  process.exit(1);
});

export default startServer;
