import { beforeEach, describe, expect, it, vi } from 'vitest';

import { building, makeView, resetIds, unit } from '../prompts/test-fixtures';
import type { GameView } from '../types';

import { CombatAgent } from './combat';
import { CommanderAgent } from './commander';
import { ProductionAgent } from './production';
import type { AgentRunContext, Directive } from './types';
import { DEFAULT_DIRECTIVE } from './types';

interface FetchCall {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

function makeMockFetch(reply: (n: number) => string | Response): {
  fn: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fn: typeof fetch = async (input, init) => {
    const body: Record<string, unknown> = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ url: String(input), body });
    const out = reply(calls.length);
    if (typeof out !== 'string') return out;
    return new Response(JSON.stringify({ choices: [{ message: { content: out } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fn, calls };
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function ctx(view: GameView, directive: Directive = DEFAULT_DIRECTIVE): AgentRunContext {
  return { view, directive };
}

function userPrompt(call: FetchCall): string {
  const messages = call.body.messages;
  if (!Array.isArray(messages)) return '';
  const user: unknown = messages[1];
  if (typeof user !== 'object' || user === null) return '';
  const content: unknown = Reflect.get(user, 'content');
  return typeof content === 'string' ? content : '';
}

const VALID_DIRECTIVE = JSON.stringify({
  armyTarget: { type: 'defend' },
  expansionPriority: 'hold',
  productionFocus: 'marine_mass',
  defensePosture: 'turtle',
});

const NO_PACING = { minGapTicks: 0, heartbeatTicks: 0 };

beforeEach(() => {
  resetIds();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('request body', () => {
  it('each agent sends system + user messages with its own effort and model', () => {
    const view = makeView({ myEntities: [unit('marine', 5, 5)] });
    const mock = makeMockFetch(() => '[]');
    const opts = { fetchFn: mock.fn, nowFn: () => 0, model: 'openclaw/x', systemPromptText: 'SYS' };
    new CommanderAgent(opts).tick(0, ctx(view));
    new ProductionAgent(opts).tick(0, ctx(view));
    new CombatAgent(opts).tick(0, ctx(view));
    expect(mock.calls.map((c) => c.body.reasoning_effort)).toEqual(['high', 'medium', 'low']);
    for (const call of mock.calls) {
      expect(call.url).toBe('/api/openclaw');
      expect(call.body.model).toBe('openclaw/x');
      expect(call.body.stream).toBe(false);
      expect(call.body.messages).toEqual([
        { role: 'system', content: 'SYS' },
        { role: 'user', content: userPrompt(call) },
      ]);
      expect(userPrompt(call).startsWith('Time 00:00')).toBe(true);
    }
  });
});

describe('nanoclaw backend', () => {
  function nanoclawFetch(output: string): { fn: typeof fetch; calls: FetchCall[]; headers: Headers[] } {
    const calls: FetchCall[] = [];
    const headers: Headers[] = [];
    const fn: typeof fetch = async (input, init) => {
      const body: Record<string, unknown> = JSON.parse(String(init?.body ?? '{}'));
      calls.push({ url: String(input), body });
      headers.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ success: true, output }), { status: 200 });
    };
    return { fn, calls, headers };
  }

  it('sends one fresh, tool-less request per call with the role prompt as system prompt', async () => {
    const mock = nanoclawFetch(VALID_DIRECTIVE);
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      backend: 'nanoclaw',
      systemPromptText: 'SYS',
      llm: { model: 'claude-opus-5-5', fast: true },
    });
    agent.tick(0, ctx(makeView()));
    await flush();
    const [call] = mock.calls;
    expect(call.url).toBe('/api/nanoclaw');
    expect(call.body).toMatchObject({
      groupFolder: 'rts-commander',
      systemPrompt: 'SYS',
      fresh: true,
      effort: 'high',
      model: 'claude-opus-5-5',
      speed: 'fast',
    });
    expect(typeof call.body.message).toBe('string');
    expect(call.body.messages).toBeUndefined();
    expect(agent.latestDirective()?.productionFocus).toBe('marine_mass');
  });

  it('lets a per-role effort override the role default and gives each role its own group', () => {
    const mock = nanoclawFetch('[]');
    const view = makeView({ myEntities: [unit('marine', 5, 5)] });
    const opts = { fetchFn: mock.fn, backend: 'nanoclaw' as const, systemPromptText: 'SYS' };
    new ProductionAgent(opts).tick(0, ctx(view));
    new CombatAgent({ ...opts, llm: { effort: 'max' } }).tick(0, ctx(view));
    expect(mock.calls.map((c) => [c.body.groupFolder, c.body.effort])).toEqual([
      ['rts-production', 'medium'],
      ['rts-combat', 'max'],
    ]);
  });

  it('reports success=false as an error', async () => {
    const fn: typeof fetch = async () =>
      new Response(JSON.stringify({ success: false, error: 'Agent response timed out' }), { status: 200 });
    const agent = new CommanderAgent({ fetchFn: fn, backend: 'nanoclaw', systemPromptText: 'SYS' });
    agent.tick(0, ctx(makeView()));
    await flush();
    expect(agent.recentExchanges()[0]).toMatchObject({
      status: 'error',
      error: 'Agent response timed out',
    });
  });

  it('anthropic backend posts the same body to the direct API route', async () => {
    const mock = nanoclawFetch(VALID_DIRECTIVE);
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      backend: 'anthropic',
      systemPromptText: 'SYS',
      llm: { model: 'claude-sonnet-5-5', effort: 'low' },
    });
    agent.tick(0, ctx(makeView()));
    await flush();
    const [call] = mock.calls;
    expect(call.url).toBe('/api/anthropic');
    expect(call.body).toMatchObject({ systemPrompt: 'SYS', model: 'claude-sonnet-5-5', effort: 'low' });
    expect(mock.headers[0].get('x-openclaw-model')).toBeNull();
    expect(agent.latestDirective()?.productionFocus).toBe('marine_mass');
  });
});

describe('openclaw backend', () => {
  it('sends the upstream model as the gateway override header', () => {
    const seen: Headers[] = [];
    const fn: typeof fetch = async (_input, init) => {
      seen.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ choices: [{ message: { content: '[]' } }] }));
    };
    new ProductionAgent({ fetchFn: fn, upstreamModel: 'openai-codex/gpt-5.4', systemPromptText: 'SYS' }).tick(
      0,
      ctx(makeView()),
    );
    expect(seen[0].get('x-openclaw-model')).toBe('openai-codex/gpt-5.4');
  });
});

describe('pacing', () => {
  it('does not overlap requests and does not refire while nothing changed', async () => {
    const mock = makeMockFetch(() => VALID_DIRECTIVE);
    const agent = new CommanderAgent({ fetchFn: mock.fn, systemPromptText: 'SYS' });
    const view = makeView();
    agent.tick(0, ctx(view));
    agent.tick(0, ctx(view));
    expect(mock.calls).toHaveLength(1);
    await flush();
    agent.tick(0, ctx(makeView({ tick: 200 })));
    expect(mock.calls).toHaveLength(1);
    agent.tick(0, ctx(makeView({ tick: 500 })));
    expect(mock.calls).toHaveLength(2);
  });

  it('refires after the minimum gap when the situation changes', async () => {
    const mock = makeMockFetch(() => VALID_DIRECTIVE);
    const agent = new CommanderAgent({ fetchFn: mock.fn, systemPromptText: 'SYS' });
    agent.tick(0, ctx(makeView()));
    await flush();
    const attacked = makeView({
      tick: 120,
      myEntities: [building('commandCenter', 100, 100)],
      visibleEnemies: [unit('marine', 105, 105, { team: 'player' })],
    });
    agent.tick(0, ctx(attacked));
    expect(mock.calls).toHaveLength(2);
  });

  it('combat does not call the model with no army', () => {
    const mock = makeMockFetch(() => '[]');
    const agent = new CombatAgent({ fetchFn: mock.fn, systemPromptText: 'SYS' });
    agent.tick(0, ctx(makeView({ myEntities: [unit('worker', 1, 1)] })));
    expect(mock.calls).toHaveLength(0);
  });
});

describe('CommanderAgent', () => {
  it('parses a directive, exposes it, and never emits commands', async () => {
    const mock = makeMockFetch(() => VALID_DIRECTIVE);
    const agent = new CommanderAgent({ fetchFn: mock.fn, systemPromptText: 'SYS' });
    expect(agent.tick(0, ctx(makeView({ tick: 40 })))).toEqual([]);
    expect(agent.isInFlight()).toBe(true);
    await flush();
    expect(agent.isInFlight()).toBe(false);
    expect(agent.latestDirective()).toMatchObject({
      armyTarget: { type: 'defend' },
      productionFocus: 'marine_mass',
      setAtTick: 40,
    });
    expect(agent.directiveHistory()).toHaveLength(1);
    expect(agent.recentExchanges()[0].status).toBe('ok');
  });

  it('keeps the previous directive on a bad reply and tells the model why next call', async () => {
    const mock = makeMockFetch((n) => (n === 1 ? VALID_DIRECTIVE : n === 2 ? 'not json' : VALID_DIRECTIVE));
    const agent = new CommanderAgent({ fetchFn: mock.fn, systemPromptText: 'SYS', pacing: NO_PACING });
    agent.tick(0, ctx(makeView()));
    await flush();
    agent.tick(0, ctx(makeView({ tick: 10 })));
    await flush();
    expect(agent.latestDirective()?.setAtTick).toBe(0);
    expect(agent.recentExchanges()[0].status).toBe('error');
    agent.tick(0, ctx(makeView({ tick: 20 })));
    expect(userPrompt(mock.calls[2])).toContain('your last directive was rejected: invalid JSON');
  });

  it('records HTTP failures as errors without throwing', async () => {
    const mock = makeMockFetch(() => new Response('boom', { status: 503 }));
    const agent = new CommanderAgent({ fetchFn: mock.fn, systemPromptText: 'SYS' });
    agent.tick(0, ctx(makeView()));
    await flush();
    expect(agent.recentExchanges()[0]).toMatchObject({ status: 'error', error: 'HTTP 503' });
    expect(agent.isInFlight()).toBe(false);
  });
});

describe('ProductionAgent', () => {
  it('expands the reply, drains it on the next tick, and reports engine rejections back', async () => {
    const rax = building('barracks', 10, 10);
    const view = makeView({ myEntities: [rax], resources: { minerals: 500, gas: 0 } });
    const mock = makeMockFetch(() => '[{"type":"produce","unit":"marine","count":2}]');
    const agent = new ProductionAgent({ fetchFn: mock.fn, systemPromptText: 'SYS', pacing: NO_PACING });
    expect(agent.tick(0, ctx(view))).toEqual([]);
    await flush();
    const drained = agent.tick(0, ctx(makeView({ ...view, tick: 5 })));
    expect(drained).toEqual([
      { type: 'produce', buildingId: rax.id, unit: 'marine' },
      { type: 'produce', buildingId: rax.id, unit: 'marine' },
    ]);
    agent.onCommandResults([
      { cmd: drained[0], ok: true },
      { cmd: drained[1], ok: false, reason: 'produce marine insufficient minerals' },
    ]);
    expect(agent.recentDecisions()[0].tickAtRequest).toBe(0);
    await flush();
    agent.tick(0, ctx(makeView({ ...view, tick: 10 })));
    const last = mock.calls[mock.calls.length - 1];
    expect(userPrompt(last)).toContain('Rejected last call');
    expect(userPrompt(last)).toContain('produce marine insufficient minerals');
  });

  it('feeds parser rejections into the next prompt', async () => {
    const view = makeView({ myEntities: [building('barracks', 10, 10)] });
    const mock = makeMockFetch(() => '[{"type":"produce","unit":"dragon"}]');
    const agent = new ProductionAgent({ fetchFn: mock.fn, systemPromptText: 'SYS', pacing: NO_PACING });
    agent.tick(0, ctx(view));
    await flush();
    agent.tick(0, ctx(makeView({ ...view, tick: 5 })));
    expect(userPrompt(mock.calls[1])).toContain('produce: unknown unit "dragon"');
  });
});

describe('CombatAgent', () => {
  it('turns a squad order into an attackMove for the squad the prompt showed', async () => {
    const marines = [unit('marine', 50, 50), unit('marine', 51, 50)];
    const view = makeView({ myEntities: marines });
    const mock = makeMockFetch(() => '[{"squad":"A","to":[80,90]}]');
    const agent = new CombatAgent({ fetchFn: mock.fn, systemPromptText: 'SYS' });
    agent.tick(0, ctx(view));
    expect(userPrompt(mock.calls[0])).toContain('A: 2 marine at (51,50)');
    await flush();
    expect(agent.tick(0, ctx(makeView({ ...view, tick: 5 })))).toEqual([
      { type: 'attackMove', unitIds: marines.map((m) => m.id), target: { x: 1288, y: 1448 } },
    ]);
  });

  it('marks an unparseable reply as an error and emits nothing', async () => {
    const view = makeView({ myEntities: [unit('marine', 50, 50)] });
    const mock = makeMockFetch(() => 'attack now!');
    const agent = new CombatAgent({ fetchFn: mock.fn, systemPromptText: 'SYS' });
    agent.tick(0, ctx(view));
    await flush();
    expect(agent.recentExchanges()[0].status).toBe('error');
    expect(agent.tick(0, ctx(makeView({ ...view, tick: 5 })))).toEqual([]);
  });
});
