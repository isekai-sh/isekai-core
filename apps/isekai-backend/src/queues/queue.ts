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

import { Queue, type JobsOptions } from 'bullmq';
import { logQueueError } from '@isekai/shared/redis';
import { RedisClientManager } from '../lib/redis-client.js';

const queues: Queue[] = [];

/**
 * A queue that requests add jobs to. The publisher runs the jobs.
 *
 * BullMQ normally waits for Redis, which would leave the request hanging, and a failed first
 * connection would break the queue until a restart. With these options it does not look at the
 * connection at all, so each call fails or works by itself.
 */
export function createProducerQueue<T>(name: string, defaultJobOptions: JobsOptions): Queue<T> {
  const queue = new Queue<T>(name, {
    connection: RedisClientManager.getConnection(),
    skipVersionCheck: true,
    skipWaitingForReady: true,
    defaultJobOptions,
  });
  queue.on('error', logQueueError(name));
  queues.push(queue as Queue);
  return queue;
}

export async function closeProducerQueues(): Promise<void> {
  await Promise.all(queues.map((queue) => queue.close()));
}
