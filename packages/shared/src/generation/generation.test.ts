import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComfyUnreachableError, comfyPromptIdFor, readComfyJson } from './index.js';

// Counting, pausing and the saved state are tested on a real database in the publisher
// (generation.postgres.test.ts)

describe('comfyPromptIdFor', () => {
  const run = '11111111-1111-4111-8111-111111111111';

  it('keeps the run id for the first try', () => {
    expect(comfyPromptIdFor(run, 1)).toBe(run);
  });

  it('gives every retry its own id, and always the same one', () => {
    const second = comfyPromptIdFor(run, 2);
    expect(second).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(comfyPromptIdFor(run, 2)).toBe(second);
    expect(comfyPromptIdFor(run, 3)).not.toBe(second);
  });
});

describe('readComfyJson', () => {
  afterEach(() => vi.unstubAllGlobals());

  const reasonFor = async (answer: () => Promise<unknown>) => {
    vi.stubGlobal('fetch', vi.fn(answer));
    const error = await readComfyJson('http://gpu.test', '/queue').catch((reason) => reason);
    expect(error).toBeInstanceOf(ComfyUnreachableError);
    return error.message;
  };

  it('says why the server could not be reached', async () => {
    const cause = Object.assign(new Error('connect'), { code: 'EHOSTUNREACH' });
    expect(
      await reasonFor(async () => Promise.reject(new TypeError('fetch failed', { cause })))
    ).toBe('No route to the server (EHOSTUNREACH)');
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    expect(await reasonFor(async () => Promise.reject(timeout))).toBe('No answer within 5 seconds');
  });

  it('does not follow the server to another address', async () => {
    const asked: (string | undefined)[] = [];
    const server = createServer(({ url }, response) => {
      asked.push(url);
      if (url === '/secret') return response.end('{"secret":true}');
      return response.writeHead(307, { Location: '/secret' }).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const { port } = server.address() as AddressInfo;
      await expect(readComfyJson(`http://127.0.0.1:${port}`, '/queue')).rejects.toThrow(
        'leads to another one'
      );
      expect(asked).toEqual(['/queue']);
    } finally {
      server.close();
    }
  });

  it('does not take the page of a proxy for an answer', async () => {
    expect(await reasonFor(async () => new Response('', { status: 502 }))).toBe(
      'ComfyUI returned HTTP 502'
    );
    expect(await reasonFor(async () => new Response('<html>'))).toBe(
      'The answer was not from ComfyUI'
    );
  });
});
