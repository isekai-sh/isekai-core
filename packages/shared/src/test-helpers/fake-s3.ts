import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local stand-in for S3 with the object requests Core makes, for tests that need the real storage
 * client. `env` holds the settings that point the client at it.
 */
export async function startFakeS3() {
  const objects = new Map<string, { body: Buffer; type: string }>();
  const deleted: string[] = [];
  const state = { mode: 'up' as 'up' | 'down' };
  /** Runs while a delete request is being answered. */
  const hooks: { onDelete?: (key: string) => unknown } = {};

  const server = createServer((request, response) => {
    const key = decodeURIComponent(new URL(request.url!, 'http://x').pathname).replace(
      /^\/bucket\//,
      ''
    );
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      if (state.mode === 'down') return void response.writeHead(503).end();
      const object = objects.get(key);

      const source = request.headers['x-amz-copy-source'];
      if (request.method === 'PUT' && source) {
        const original = objects.get(
          decodeURIComponent(String(source)).replace(/^\/?bucket\//, '')
        );
        if (!original) return void response.writeHead(404).end();
        objects.set(key, original);
        const body = '<CopyObjectResult><ETag>"copy"</ETag></CopyObjectResult>';
        return void response.writeHead(200, { 'Content-Type': 'application/xml' }).end(body);
      }
      if (request.method === 'PUT') {
        objects.set(key, {
          body: Buffer.concat(chunks),
          type: request.headers['content-type'] ?? 'application/octet-stream',
        });
        return void response.writeHead(200).end();
      }
      if (request.method === 'DELETE') {
        deleted.push(key);
        await hooks.onDelete?.(key);
        if (!objects.delete(key)) {
          // S3 answers 204 here too, but not every storage does
          const body = '<Error><Code>NoSuchKey</Code></Error>';
          return void response.writeHead(404, { 'Content-Type': 'application/xml' }).end(body);
        }
        return void response.writeHead(204).end();
      }
      if (!object) return void response.writeHead(404).end();
      response.writeHead(200, {
        'Content-Type': object.type,
        'Content-Length': object.body.length,
      });
      response.end(request.method === 'HEAD' ? undefined : object.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    objects,
    /** Every key a delete request came in for. */
    deleted,
    state,
    hooks,
    put: (key: string, size = 4, type = 'image/png') =>
      void objects.set(key, { body: Buffer.alloc(size), type }),
    reset() {
      objects.clear();
      deleted.length = 0;
      state.mode = 'up';
      hooks.onDelete = undefined;
    },
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
    env: {
      S3_ENDPOINT: endpoint,
      S3_REGION: 'us-east-1',
      S3_ACCESS_KEY_ID: 'test',
      S3_SECRET_ACCESS_KEY: 'test',
      S3_BUCKET_NAME: 'bucket',
      S3_PUBLIC_URL: `${endpoint}/bucket`,
      S3_FORCE_PATH_STYLE: 'true',
      S3_PATH_PREFIX: '',
      S3_PRESIGNED_ENDPOINT: '',
    },
  };
}
