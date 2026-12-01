import { describe, expect, it, vi } from 'vitest';

import { nanoclawBodyFields, openclawHeaders } from './llm-options';
import { NanoclawPlayer } from './nanoclaw-player';
import { OpenClawPlayer } from './openclaw-player';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('llm options', () => {
  it('maps lobby options to Nanoclaw body fields', () => {
    expect(nanoclawBodyFields({})).toEqual({});
    expect(nanoclawBodyFields({ model: 'claude-opus-5-5', effort: 'high', fast: true })).toEqual({
      model: 'claude-opus-5-5',
      effort: 'high',
      speed: 'fast',
    });
  });

  it('adds the gateway override header only when a model is chosen', () => {
    expect(openclawHeaders(undefined)).toEqual({ 'Content-Type': 'application/json' });
    expect(openclawHeaders('openai-codex/gpt-5.4')['x-openclaw-model']).toBe('openai-codex/gpt-5.4');
  });

  it('NanoclawPlayer sends the chosen model, effort and speed', async () => {
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => jsonResponse({ success: true, output: '[]' }));
    const p = new NanoclawPlayer('enemy', {
      fetchFn,
      llm: { model: 'claude-fable-5-2', effort: 'xhigh', fast: true },
    });
    await p.warmup();
    const init = fetchFn.mock.calls[0]?.[1];
    const body: unknown = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: 'claude-fable-5-2', effort: 'xhigh', speed: 'fast', groupFolder: 'rts-ai' });
  });

  it('OpenClawPlayer sends the upstream model header', async () => {
    const fetchFn = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => jsonResponse({ choices: [{ message: { content: '[]' } }] }));
    const p = new OpenClawPlayer('enemy', { fetchFn, upstreamModel: 'openai-codex/gpt-5.4' });
    await p.warmup();
    const init = fetchFn.mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json', 'x-openclaw-model': 'openai-codex/gpt-5.4' });
  });
});
