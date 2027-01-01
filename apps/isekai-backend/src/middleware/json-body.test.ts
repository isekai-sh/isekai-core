/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { applyJsonBodyParsers } from './json-body.js';

const servers: ReturnType<ReturnType<typeof express>['listen']>[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        })
    )
  );
});

function startTestServer() {
  const app = express();
  applyJsonBodyParsers(app);
  app.post('/api/generation/recipes', (req, res) => res.json({ length: req.body.value.length }));
  app.post('/api/other', (_req, res) => res.sendStatus(204));
  app.post(['/api/posts/edit', '/api/posts/undo-edit'], (req, res) =>
    res.json({ length: req.body.value.length })
  );

  const server = app.listen(0);
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe('JSON body parsing', () => {
  it('accepts Generation requests larger than the default 100 KiB limit', async () => {
    const baseUrl = startTestServer();
    const value = 'x'.repeat(200 * 1024);

    const response = await fetch(`${baseUrl}/api/generation/recipes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ length: value.length });
  });

  it('retains the default JSON limit for other endpoints', async () => {
    const baseUrl = startTestServer();

    const response = await fetch(`${baseUrl}/api/other`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(200 * 1024) }),
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ error: 'Request body too large' });
  });

  it('answers malformed JSON with 400 and a message', async () => {
    const baseUrl = startTestServer();

    const response = await fetch(`${baseUrl}/api/other`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"value":',
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Invalid JSON',
      message: 'The request body is not valid JSON.',
    });
  });

  it('accepts long descriptions, and takes back an edit of 100 posts', async () => {
    const baseUrl = startTestServer();
    const post = (path: string, size: number) =>
      fetch(`${baseUrl}/api/posts${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: 'x'.repeat(size) }),
      });

    expect((await post('/edit', 240_000)).status).toBe(200);
    expect((await post('/undo-edit', 6_500_000)).status).toBe(200);

    const refused = await post('/edit', 6_500_000);
    expect(refused.status).toBe(413);
    await expect(refused.json()).resolves.toEqual({
      error: 'Request body too large',
      message: 'The request is too large. Send fewer items and try again.',
    });
  });
});
