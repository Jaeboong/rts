// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import type Anthropic from '@anthropic-ai/sdk';

import { buildParams, parseAgentRequest, runAgentRequest, type AgentRequest, type CreateMessage } from './anthropic';
import { createApiHandler } from './api';

const BASE: AgentRequest = {
  message: 'state',
  systemPrompt: 'you are commander',
  model: 'claude-opus-5-5',
  fast: false,
  timeoutMs: 1000,
};

function textMessage(text: string, stop: Anthropic.Beta.BetaStopReason = 'end_turn'): Anthropic.Beta.BetaMessage {
  const msg: unknown = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  return msg as Anthropic.Beta.BetaMessage;
}

describe('parseAgentRequest', () => {
  it('reads the Nanoclaw-shaped body', () => {
    const r = parseAgentRequest({
      message: 'm',
      systemPrompt: 's',
      model: 'claude-haiku-5-5',
      effort: 'low',
      speed: 'fast',
      timeoutMs: 5000,
      groupFolder: 'rts-combat',
      fresh: true,
    });
    expect(r).toEqual({ message: 'm', systemPrompt: 's', model: 'claude-haiku-5-5', effort: 'low', fast: true, timeoutMs: 5000 });
  });

  it('defaults model and timeout, drops unknown effort', () => {
    const r = parseAgentRequest({ message: 'm', systemPrompt: 's', effort: 'extreme' });
    expect(r).toEqual({ message: 'm', systemPrompt: 's', model: 'claude-opus-5-5', fast: false, timeoutMs: 120000 });
  });

  it('rejects missing prompt pieces and odd model ids', () => {
    expect(parseAgentRequest({ systemPrompt: 's' })).toBe('missing "message"');
    expect(parseAgentRequest({ message: 'm' })).toBe('missing "systemPrompt"');
    expect(parseAgentRequest({ message: 'm', systemPrompt: 's', model: '../etc' })).toBe('invalid "model"');
    expect(parseAgentRequest(null)).toBe('body must be an object');
  });
});

describe('buildParams', () => {
  it('sends effort, fast mode, cached system prompt and refusal fallback', () => {
    const p = buildParams({ ...BASE, effort: 'high', fast: true });
    expect(p.model).toBe('claude-opus-5-5');
    expect(p.output_config).toEqual({ effort: 'high' });
    expect(p.speed).toBe('fast');
    expect(p.fallbacks).toBe('default');
    expect(p.system).toEqual([{ type: 'text', text: 'you are commander', cache_control: { type: 'ephemeral' } }]);
    expect(p.messages).toEqual([{ role: 'user', content: 'state' }]);
  });

  it('omits fallback for Haiku and speed when not fast', () => {
    const p = buildParams({ ...BASE, model: 'claude-haiku-5-5' });
    expect(p.fallbacks).toBeUndefined();
    expect(p.betas).toBeUndefined();
    expect(p.speed).toBeUndefined();
    expect(p.output_config).toBeUndefined();
  });
});

describe('runAgentRequest', () => {
  it('returns the joined text output', async () => {
    const create: CreateMessage = async () => textMessage(' {"a":1} ');
    expect(await runAgentRequest(create, BASE)).toEqual({ success: true, output: '{"a":1}' });
  });

  it('reports a refusal as a failure', async () => {
    const create: CreateMessage = async () => textMessage('', 'refusal');
    expect(await runAgentRequest(create, BASE)).toEqual({ success: false, error: 'model refused the request' });
  });

  it('turns thrown errors into a failure reply', async () => {
    const create: CreateMessage = async () => {
      throw new Error('socket hang up');
    };
    expect(await runAgentRequest(create, BASE)).toEqual({ success: false, error: 'socket hang up' });
  });
});

describe('/api/anthropic routes', () => {
  let app: Server | null = null;

  async function start(create?: CreateMessage): Promise<string> {
    const handler = createApiHandler({ mapsDir: '.', toolsDir: '.', ...(create ? { anthropicCreate: create } : {}) });
    app = createServer((req, res) => handler(req, res, () => res.end()));
    await new Promise<void>((done) => app?.listen(0, '127.0.0.1', done));
    const { port } = app.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  afterEach(async () => {
    await new Promise<void>((done) => (app ? app.close(() => done()) : done()));
    app = null;
  });

  it('status reports whether a key is configured', async () => {
    const base = await start();
    expect(await (await fetch(`${base}/api/anthropic/status`)).json()).toEqual({ ok: false, message: 'CLAUDE_API_KEY not set' });
  });

  it('fails clearly without a key', async () => {
    const base = await start();
    const r = await fetch(`${base}/api/anthropic`, { method: 'POST', body: JSON.stringify({ message: 'm', systemPrompt: 's' }) });
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ success: false, error: 'CLAUDE_API_KEY not configured' });
  });

  it('answers in the Nanoclaw reply shape', async () => {
    const seen: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
    const base = await start(async (p) => {
      seen.push(p);
      return textMessage('[]');
    });
    const r = await fetch(`${base}/api/anthropic`, {
      method: 'POST',
      body: JSON.stringify({ message: 'm', systemPrompt: 's', model: 'claude-sonnet-5-5', effort: 'medium' }),
    });
    expect(await r.json()).toEqual({ success: true, output: '[]' });
    expect(seen[0].model).toBe('claude-sonnet-5-5');
  });

  it('rejects a bad body with 400', async () => {
    const base = await start(async () => textMessage('[]'));
    const r = await fetch(`${base}/api/anthropic`, { method: 'POST', body: '{' });
    expect(r.status).toBe(400);
  });
});
