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

import type { Job } from 'bullmq';
import type { PrismaClient, User, Deviation, DeviationFile } from '@prisma/client';
import type { UploadMode } from '../index.js';

/**
 * Dependencies required by the publisher core logic
 * Allows dependency injection for service-specific implementations
 */
export interface PublisherDependencies {
  /** Prisma client for database operations */
  prisma: PrismaClient;

  /** Structured logger instance */
  logger: any; // Will use StructuredLogger type

  /** Rate limiter instance */
  rateLimiter: any; // Will use AdaptiveRateLimiter type

  /** Metrics collector instance */
  metricsCollector: any; // Will use PublisherMetricsCollector type

  /**
   * Publish the files that are not live yet and return the results of all of them. Saves
   * each file's state as it goes, and sends a file only while `lockId` holds the post.
   * Throws MayBeLiveError if a file may or may not have gone live.
   */
  publishToDeviantArt: (
    deviation: Deviation & { files: DeviationFile[]; user: User },
    user: User,
    uploadMode: UploadMode,
    lockId: string
  ) => Promise<PublishResult | PublishResult[]>;

  /**
   * Find out whether the files that may be live are, without sending anything:
   * `resolved` if all were found and saved, `wait` to look again later, `ask` if only the
   * artist can tell.
   */
  reconcile: (
    deviation: Deviation & { files: DeviationFile[]; user: User },
    user: User
  ) => Promise<'resolved' | 'wait' | 'ask'>;

  /** Function to queue storage cleanup */
  queueStorageCleanup: (deviationId: string, userId: string) => Promise<void>;

  /** Error categorizer instance */
  errorCategorizer: any; // Will use ErrorCategorizer type
}

/**
 * Job data structure for deviation publishing
 */
export interface DeviationPublishJobData {
  deviationId: string;
  userId: string;
  uploadMode: UploadMode;
}

/**
 * Result from a single deviation publish
 */
export interface PublishResult {
  /** Null when only the link is known, because the artist gave it */
  deviationId: string | null;
  url: string;
}

/**
 * Result from the publish job
 */
export interface PublishJobResult {
  success: boolean;
  alreadyPublished?: boolean;
  alreadyRunning?: boolean; // Lock was already held by another worker
  noLongerScheduled?: boolean; // Cancelled, trashed or deleted since the job was queued
  isPaused?: boolean; // The account is paused, so the post stays scheduled
  results?: PublishResult[];
}

/**
 * Deviation with related data needed for publishing
 */
export type DeviationWithRelations = Deviation & {
  files: DeviationFile[];
  user: User;
};
