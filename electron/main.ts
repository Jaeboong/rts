import { app, BrowserWindow, shell } from 'electron';
import { promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

import { createApiHandler } from '../server/api.js';
import { loadEnvFile } from './env.js';

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2',
};

const appRoot = app.getAppPath();
const distDir = resolve(appRoot, 'dist');
const userMapsDir = app.isPackaged ? join(app.getPath('userData'), 'maps') : resolve(appRoot, 'public', 'maps');

async function startServer(): Promise<string> {
  const envPath = app.isPackaged ? join(app.getPath('userData'), 'config.env') : resolve(appRoot, '.env');
  const env = await loadEnvFile(envPath);
  const api = createApiHandler({
    nanoclawUrl: env.NANOCLAW_URL,
    nanoclawToken: env.NANOCLAW_TOKEN,
    anthropicApiKey: env.CLAUDE_API_KEY || env.ANTHROPIC_API_KEY,
    openclawUrl: env.OPENCLAW_URL,
    openclawToken: env.OPENCLAW_GATEWAY_TOKEN,
    mapsDir: userMapsDir,
    bundledMapsDirs: app.isPackaged ? [join(distDir, 'maps')] : [],
    toolsDir: app.isPackaged ? join(process.resourcesPath, 'tools') : resolve(appRoot, 'tools'),
  });
  const server = createServer((req, res) => {
    api(req, res, () => {
      serveStatic(req, res).catch((err: unknown) => {
        console.error('[static]', err);
        res.statusCode = 500;
        res.end();
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('server has no TCP address');
  return `http://127.0.0.1:${addr.port}`;
}

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    return void res.end();
  }
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const candidates = rel.startsWith('maps/')
    ? [safeJoin(userMapsDir, rel.slice('maps/'.length)), safeJoin(distDir, rel)]
    : [safeJoin(distDir, rel)];
  for (const file of candidates) {
    if (!file) continue;
    try {
      const body = await fs.readFile(file);
      res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
      return void res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      continue;
    }
  }
  res.statusCode = 404;
  res.end();
}

function safeJoin(root: string, rel: string): string | null {
  const full = normalize(join(root, rel));
  return full.startsWith(root + sep) ? full : null;
}

async function createWindow(): Promise<void> {
  const origin = await startServer();
  const win = new BrowserWindow({
    width: 1600,
    height: 960,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin)) return { action: 'allow' };
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  await win.loadURL(`${origin}/`);
}

app.whenReady().then(createWindow).catch((err: unknown) => {
  console.error('[electron] startup failed:', err);
  app.quit();
});

app.on('window-all-closed', () => app.quit());
