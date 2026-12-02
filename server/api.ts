import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve, sep } from 'node:path';

import { parseAgentRequest, runAgentRequest, sdkCreateMessage, type CreateMessage } from './anthropic.js';

export interface ApiConfig {
  readonly nanoclawUrl?: string;
  readonly nanoclawToken?: string;
  readonly openclawUrl?: string;
  readonly openclawToken?: string;
  /** Direct Anthropic API key (CLAUDE_API_KEY / ANTHROPIC_API_KEY). Never sent to the renderer. */
  readonly anthropicApiKey?: string;
  /** Test seam: replaces the SDK call made with anthropicApiKey. */
  readonly anthropicCreate?: CreateMessage;
  readonly mapsDir: string;
  /** Read-only map dirs listed alongside mapsDir (e.g. maps bundled with the app). */
  readonly bundledMapsDirs?: readonly string[];
  readonly toolsDir: string;
}

export type Next = () => void;
export type ApiHandler = (req: IncomingMessage, res: ServerResponse, next: Next) => void;

// Request bodies are forwarded verbatim; only these client headers pass through.
const FORWARDED_HEADERS: readonly string[] = ['x-openclaw-model'];

const MAP_NAME_RE =/^[A-Za-z0-9_-]{1,64}$/;

export function createApiHandler(cfg: ApiConfig): ApiHandler {
  return (req, res, next) => {
    const path = (req.url ?? '').split('?')[0];
    const route = ROUTES[path];
    if (!route) return next();
    route(cfg, req, res).catch((err: unknown) => {
      console.error(`[api] ${path} failed:`, err);
      if (!res.headersSent) respondJson(res, 502, { ok: false, error: String(err) });
    });
  };
}

type Route = (cfg: ApiConfig, req: IncomingMessage, res: ServerResponse) => Promise<void>;

const ROUTES: Readonly<Record<string, Route>> = {
  '/api/nanoclaw': (cfg, req, res) =>
    proxy(req, res, cfg.nanoclawUrl, '/api/agent-message', cfg.nanoclawToken),
  '/api/openclaw': (cfg, req, res) =>
    proxy(req, res, cfg.openclawUrl, '/v1/chat/completions', cfg.openclawToken),
  '/api/anthropic': anthropicMessage,
  '/api/anthropic/status': anthropicStatus,
  '/api/start-backend': startBackend,
  '/api/maps/save': saveMap,
  '/api/maps': listMaps,
};

async function proxy(
  req: IncomingMessage,
  res: ServerResponse,
  base: string | undefined,
  upstreamPath: string,
  token: string | undefined,
): Promise<void> {
  if (req.method !== 'POST') return void sendStatus(res, 405);
  if (!base) return respondJson(res, 500, { ok: false, error: 'backend URL not configured' });
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  for (const name of FORWARDED_HEADERS) {
    const v = req.headers[name];
    if (typeof v === 'string') headers[name] = v;
  }
  const upstream = await fetch(`${base}${upstreamPath}`, {
    method: 'POST',
    headers,
    body: await readBody(req),
  });
  res.statusCode = upstream.status;
  res.setHeader('Content-Type', 'application/json');
  res.end(await upstream.text());
}

async function anthropicMessage(cfg: ApiConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') return void sendStatus(res, 405);
  const create = cfg.anthropicCreate ?? (cfg.anthropicApiKey ? sdkCreateMessage(cfg.anthropicApiKey) : null);
  if (!create) return respondJson(res, 500, { success: false, error: 'CLAUDE_API_KEY not configured' });
  let raw: unknown;
  try {
    raw = JSON.parse(await readBody(req));
  } catch {
    return respondJson(res, 400, { success: false, error: 'invalid JSON body' });
  }
  const parsed = parseAgentRequest(raw);
  if (typeof parsed === 'string') return respondJson(res, 400, { success: false, error: parsed });
  const reply = await runAgentRequest(create, parsed);
  respondJson(res, 200, reply);
}

async function anthropicStatus(cfg: ApiConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET') return void sendStatus(res, 405);
  const configured = Boolean(cfg.anthropicCreate ?? cfg.anthropicApiKey);
  respondJson(res, 200, { ok: configured, message: configured ? 'API key configured' : 'CLAUDE_API_KEY not set' });
}

async function startBackend(cfg: ApiConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') return void sendStatus(res, 405);
  const kind = parseJson(await readBody(req), 'kind');
  const script = kind === 'codex' ? 'start-codex.ps1' : kind === 'claude' ? 'start-claude.ps1' : null;
  if (!script) return respondJson(res, 400, { ok: false, message: `unknown kind: ${String(kind)}` });
  const result = await runPowerShell(resolve(cfg.toolsDir, script));
  respondJson(res, result.ok ? 200 : 500, result);
}

function runPowerShell(scriptPath: string): Promise<{ ok: boolean; message: string }> {
  return new Promise((done) => {
    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true },
    );
    let buf = '';
    ps.stdout.on('data', (c: Buffer) => (buf += c.toString()));
    ps.stderr.on('data', (c: Buffer) => (buf += c.toString()));
    ps.on('error', (err) => done({ ok: false, message: `spawn failed: ${err.message}` }));
    ps.on('close', (code) => done({ ok: code === 0, message: buf.trim() }));
  });
}

async function saveMap(cfg: ApiConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') return void sendStatus(res, 405);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readBody(req));
  } catch {
    return respondJson(res, 400, { ok: false, message: 'invalid JSON body' });
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return respondJson(res, 400, { ok: false, message: 'body must be an object' });
  }
  const name: unknown = Reflect.get(parsed, 'name');
  const map: unknown = Reflect.get(parsed, 'map');
  if (typeof name !== 'string' || !MAP_NAME_RE.test(name)) {
    return respondJson(res, 400, { ok: false, message: `invalid map name; allowed: ${MAP_NAME_RE.source}` });
  }
  if (map === undefined || map === null) {
    return respondJson(res, 400, { ok: false, message: 'missing "map" field' });
  }
  await fs.mkdir(cfg.mapsDir, { recursive: true });
  const target = resolve(cfg.mapsDir, `${name}.json`);
  if (!target.startsWith(cfg.mapsDir + sep)) {
    return respondJson(res, 400, { ok: false, message: 'resolved path outside maps dir' });
  }
  const json = JSON.stringify(map, null, 2);
  await fs.writeFile(target, json, 'utf8');
  respondJson(res, 200, { ok: true, message: `saved ${name}.json`, path: target });
}

async function listMaps(cfg: ApiConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET') return void sendStatus(res, 405);
  const dirs = [cfg.mapsDir, ...(cfg.bundledMapsDirs ?? [])];
  const names = new Set<string>();
  for (const dir of dirs) {
    for (const f of await readDirOrEmpty(dir)) {
      const n = f.endsWith('.json') ? f.slice(0, -'.json'.length) : '';
      if (MAP_NAME_RE.test(n)) names.add(n);
    }
  }
  respondJson(res, 200, { ok: true, maps: [...names].sort() });
}

async function readDirOrEmpty(dir: string): Promise<readonly string[]> {
  try {
    return await fs.readdir(dir);
  } catch (err: unknown) {
    if (err instanceof Error && Reflect.get(err, 'code') === 'ENOENT') return [];
    throw err;
  }
}

function parseJson(body: string, key: string): unknown {
  try {
    const obj: unknown = JSON.parse(body);
    return typeof obj === 'object' && obj !== null ? Reflect.get(obj, key) : undefined;
  } catch {
    return undefined;
  }
}

function sendStatus(res: ServerResponse, status: number): void {
  res.statusCode = status;
  res.end();
}

export function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((done, fail) => {
    let body = '';
    req.on('data', (c: Buffer | string) => (body += c.toString()));
    req.on('end', () => done(body));
    req.on('error', fail);
  });
}
