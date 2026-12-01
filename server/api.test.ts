// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApiHandler, type ApiConfig } from './api';

interface Captured {
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

function listen(server: Server): Promise<string> {
  return new Promise((done) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      done(`http://127.0.0.1:${port}`);
    }),
  );
}

describe('createApiHandler', () => {
  let mapsDir: string;
  let upstream: Server;
  let upstreamUrl: string;
  let captured: Captured[];
  let app: Server;
  let base: string;

  async function startApp(overrides: Partial<ApiConfig> = {}): Promise<void> {
    const handler = createApiHandler({
      openclawUrl: upstreamUrl,
      openclawToken: 'secret-token',
      nanoclawUrl: upstreamUrl,
      mapsDir,
      toolsDir: mapsDir,
      ...overrides,
    });
    app = createServer((req, res) =>
      handler(req, res, () => {
        res.statusCode = 404;
        res.end('fallthrough');
      }),
    );
    base = await listen(app);
  }

  beforeEach(async () => {
    mapsDir = await mkdtemp(join(tmpdir(), 'rts2-maps-'));
    captured = [];
    upstream = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        captured.push({ path: req.url ?? '', headers: req.headers, body });
        res.setHeader('Content-Type', 'application/json');
        res.end('{"choices":[]}');
      });
    });
    upstreamUrl = await listen(upstream);
  });

  afterEach(async () => {
    app?.close();
    upstream.close();
    await rm(mapsDir, { recursive: true, force: true });
  });

  it('proxies openclaw with the server-side token and the model header only', async () => {
    await startApp();
    const res = await fetch(`${base}/api/openclaw`, {
      method: 'POST',
      headers: { 'x-openclaw-model': 'gpt-x', cookie: 'leak=1' },
      body: '{"messages":[]}',
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"choices":[]}');
    expect(captured[0].path).toBe('/v1/chat/completions');
    expect(captured[0].headers.authorization).toBe('Bearer secret-token');
    expect(captured[0].headers['x-openclaw-model']).toBe('gpt-x');
    expect(captured[0].headers.cookie).toBeUndefined();
    expect(captured[0].body).toBe('{"messages":[]}');
  });

  it('forwards the nanoclaw body verbatim without auth when no token is set', async () => {
    await startApp();
    await fetch(`${base}/api/nanoclaw`, { method: 'POST', body: '{"model":"m","effort":"high","fast":true}' });
    expect(captured[0].path).toBe('/api/agent-message');
    expect(captured[0].headers.authorization).toBeUndefined();
    expect(captured[0].body).toBe('{"model":"m","effort":"high","fast":true}');
  });

  it('returns 500 when the backend URL is not configured', async () => {
    await startApp({ openclawUrl: undefined });
    const res = await fetch(`${base}/api/openclaw`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(500);
  });

  it('rejects non-POST on proxy routes', async () => {
    await startApp();
    expect((await fetch(`${base}/api/openclaw`)).status).toBe(405);
  });

  it('saves a map and lists it', async () => {
    await startApp();
    const save = await fetch(`${base}/api/maps/save`, {
      method: 'POST',
      body: JSON.stringify({ name: 'arena_1', map: { w: 4 } }),
    });
    expect(save.status).toBe(200);
    expect(JSON.parse(await readFile(join(mapsDir, 'arena_1.json'), 'utf8'))).toEqual({ w: 4 });
    await writeFile(join(mapsDir, 'notes.txt'), 'x');
    const list = (await (await fetch(`${base}/api/maps`)).json()) as { maps: string[] };
    expect(list.maps).toEqual(['arena_1']);
  });

  it('rejects path-traversal map names', async () => {
    await startApp();
    const res = await fetch(`${base}/api/maps/save`, {
      method: 'POST',
      body: JSON.stringify({ name: '../evil', map: {} }),
    });
    expect(res.status).toBe(400);
  });

  it('lists no maps when the directory is missing', async () => {
    await startApp({ mapsDir: join(mapsDir, 'missing') });
    const list = (await (await fetch(`${base}/api/maps`)).json()) as { maps: string[] };
    expect(list.maps).toEqual([]);
  });

  it('merges bundled map dirs into the listing without duplicates', async () => {
    const bundled = await mkdtemp(join(tmpdir(), 'rts2-bundled-'));
    await writeFile(join(bundled, 'preset.json'), '{}');
    await writeFile(join(bundled, 'arena_1.json'), '{}');
    await writeFile(join(mapsDir, 'arena_1.json'), '{}');
    await startApp({ bundledMapsDirs: [bundled] });
    const list = (await (await fetch(`${base}/api/maps`)).json()) as { maps: string[] };
    expect(list.maps).toEqual(['arena_1', 'preset']);
    await rm(bundled, { recursive: true, force: true });
  });

  it('rejects unknown backend kinds', async () => {
    await startApp();
    const res = await fetch(`${base}/api/start-backend`, { method: 'POST', body: '{"kind":"rm"}' });
    expect(res.status).toBe(400);
  });

  it('falls through for non-api paths', async () => {
    await startApp();
    const res = await fetch(`${base}/index.html`);
    expect(await res.text()).toBe('fallthrough');
  });
});
