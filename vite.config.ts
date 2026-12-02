/// <reference types="vitest" />
import { resolve } from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { configDefaults } from 'vitest/config';

import { createApiHandler, type ApiConfig } from './server/api';

// Multi-page entry: game (/) and admin (/admin.html). Test env is jsdom for DOM-based admin tests.
// Worktree directory is excluded so vitest doesn't pick up parallel agent test trees.
export default defineConfig(({ mode }) => {
  // Vite does NOT auto-populate process.env from .env files for the config /
  // plugin layer — only VITE_ vars get inlined into client. We need NANOCLAW_URL
  // and NANOCLAW_TOKEN at request time inside the bridge plugin, so load them
  // explicitly here. Empty prefix '' = load all keys, not just VITE_*.
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [
      apiBridgePlugin({
        nanoclawUrl: env.NANOCLAW_URL,
        nanoclawToken: env.NANOCLAW_TOKEN,
        anthropicApiKey: env.CLAUDE_API_KEY || env.ANTHROPIC_API_KEY,
        openclawUrl: env.OPENCLAW_URL,
        openclawToken: env.OPENCLAW_GATEWAY_TOKEN,
        mapsDir: resolve(__dirname, 'public', 'maps'),
        toolsDir: resolve(__dirname, 'tools'),
      }),
    ],
    server: {
      host: true,
      port: 5173,
      // HMR off — concurrent subagent edits otherwise reload the page mid-test
      // and trash the running game state (NanoclawPlayer warmup re-runs, world
      // resets). Manual F5 to pull in code changes.
      hmr: false,
    },
    build: {
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'index.html'),
          admin: resolve(__dirname, 'admin.html'),
          editor: resolve(__dirname, 'editor.html'),
          ai: resolve(__dirname, 'ai.html'),
        },
      },
    },
    test: {
      environment: 'jsdom',
      exclude: [...configDefaults.exclude, '.claude/worktrees/**'],
    },
  };
});


// Dev-server mount of the shared /api/* handlers (server/api.ts). The Electron
// main process mounts the same handlers, so tokens never reach the renderer.
function apiBridgePlugin(cfg: ApiConfig): Plugin {
  return {
    name: 'rts2-api-bridge',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(createApiHandler(cfg));
    },
  };
}
