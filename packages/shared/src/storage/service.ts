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

import {
  CopyObjectCommand,
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type {
  RequestOptions,
  S3Config,
  StorageObjectMetadata,
  StorageService,
  UploadOptions,
} from './types.js';

const sendOptions = ({ timeoutMs }: RequestOptions) =>
  timeoutMs ? { abortSignal: AbortSignal.timeout(timeoutMs) } : {};

/** True if only the object is missing. A missing bucket is a 404 too, but an error. */
function isMissingObject(error: unknown): boolean {
  const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  if (name === 'NoSuchBucket') return false;
  return $metadata?.httpStatusCode === 404 || name === 'NotFound' || name === 'NoSuchKey';
}

/**
 * S3-compatible storage service.
 *
 * Works with AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces,
 * Backblaze B2, and any other S3-compatible storage provider.
 */
export class S3StorageService implements StorageService {
  private client: S3Client;
  private presignedClient: S3Client;
  private bucket: string;
  private publicUrl?: string;
  private pathPrefix: string;

  constructor(config: S3Config) {
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: config.forcePathStyle ?? false,
    });

    // Create a separate client for presigned URLs if a different endpoint is configured.
    // This is needed in Docker environments where the backend uses an internal hostname
    // (e.g., http://minio:9000) but browsers need an external URL (e.g., http://localhost:9000).
    const presignedEndpoint = config.presignedEndpoint || config.endpoint;
    this.presignedClient = new S3Client({
      region: config.region,
      endpoint: presignedEndpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: config.forcePathStyle ?? false,
    });

    this.bucket = config.bucket;
    this.publicUrl = config.publicUrl;
    this.pathPrefix = config.pathPrefix || '';
  }

  async upload(
    key: string,
    buffer: Buffer,
    contentType: string,
    options: UploadOptions = {}
  ): Promise<void> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: buffer,
      ContentType: contentType,
      ContentLength: buffer.length,
      ...(options.cacheControl ? { CacheControl: options.cacheControl } : {}),
    });
    await this.client.send(command);
  }

  async download(key: string): Promise<Buffer> {
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
    );

    if (!response.Body) {
      throw new Error(`Storage object has no body: ${key}`);
    }

    if (typeof response.Body.transformToByteArray === 'function') {
      return Buffer.from(await response.Body.transformToByteArray());
    }

    const chunks: Buffer[] = [];
    for await (const chunk of response.Body as AsyncIterable<Uint8Array | string>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  async head(key: string, options: RequestOptions = {}): Promise<StorageObjectMetadata | null> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
        sendOptions(options)
      );
      return {
        contentLength: response.ContentLength,
        contentType: response.ContentType,
        etag: response.ETag,
        lastModified: response.LastModified,
      };
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  }

  async copy(from: string, to: string, options: RequestOptions = {}): Promise<void> {
    const command = new CopyObjectCommand({
      Bucket: this.bucket,
      Key: to,
      CopySource: encodeURI(`${this.bucket}/${from}`),
    });
    await this.client.send(command, sendOptions(options));
  }

  async delete(key: string, options: RequestOptions = {}): Promise<void> {
    const command = new DeleteObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });
    try {
      await this.client.send(command, sendOptions(options));
    } catch (error) {
      if (!isMissingObject(error)) throw error;
    }
  }

  async getPresignedUploadUrl(
    key: string,
    contentType: string,
    contentLength: number,
    expiresIn: number = 900
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    });
    // Use presignedClient which may have a browser-accessible endpoint
    // The type has to be named to be part of the signature. Without it a link for a picture would
    // also store a web page, under the address of the bucket.
    const signableHeaders = new Set(['content-type']);
    return getSignedUrl(this.presignedClient, command, { expiresIn, signableHeaders });
  }

  getPublicUrl(key: string): string {
    if (!this.publicUrl) {
      throw new Error('Public URL not configured. Set S3_PUBLIC_URL environment variable.');
    }
    // Remove trailing slash from publicUrl if present
    const baseUrl = this.publicUrl.replace(/\/$/, '');
    return `${baseUrl}/${key}`;
  }

  getClient(): S3Client {
    return this.client;
  }

  getBucket(): string {
    return this.bucket;
  }

  getPathPrefix(): string {
    return this.pathPrefix;
  }
}

/**
 * Create a storage service from configuration.
 */
export function createStorageService(config: S3Config): StorageService {
  return new S3StorageService(config);
}

// ============================================
// Singleton helpers for apps that need direct S3 client access
// ============================================

import { getS3ConfigFromEnv } from './config.js';

let _s3Client: S3Client | null = null;
let _storageConfig: { bucketName: string; publicUrl?: string; pathPrefix: string } | null = null;

/**
 * Get a shared S3 client instance.
 * Uses environment configuration to create the client on first call.
 */
export function getS3Client(): S3Client {
  if (!_s3Client) {
    const config = getS3ConfigFromEnv();
    _s3Client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: config.forcePathStyle ?? false,
    });
  }
  return _s3Client;
}

/**
 * Get storage configuration for direct bucket access.
 */
export function getStorageConfig(): { bucketName: string; publicUrl?: string; pathPrefix: string } {
  if (!_storageConfig) {
    const config = getS3ConfigFromEnv();
    _storageConfig = {
      bucketName: config.bucket,
      publicUrl: config.publicUrl,
      pathPrefix: config.pathPrefix || '',
    };
  }
  return _storageConfig;
}
